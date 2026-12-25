import type { Family } from './registry.ts'
import { RouterHttp, type Reply } from './http.ts'
import { objects, records, vars } from './jsdata.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LineStats, type RouterInfo, type WanStatus,
} from './types.ts'

/**
 * Huawei DN/HG/EG 8xxx gateways (WE's DN8245V-56 among them). Data pages are .asp files holding JS literals;
 * every write is `<verb>.cgi?x=<TR-069 path>&RequestFile=<page>` with a one-time token read from that page.
 */
const PAGE = {
  info: 'html/ssmp/deviceinfo/deviceinfo.asp',
  dsl: 'html/ssmp/deviceinfo/dslinfo.asp',
  wan: 'html/bbsp/waninfo/waninfo_tedata.asp',
  devices: 'html/bbsp/common/GetLanUserDevInfo.asp',
  stations: 'html/amp/wlaninfo/getassociateddeviceinfo.asp',
  wifiFilter: 'html/bbsp/wlanmacfilter/wlanmacfilter.asp',
  lanFilter: 'html/bbsp/macfilter/macfilter.asp',
  qos: 'html/bbsp/qosconfig/qosconfig.asp',
  parental: 'html/bbsp/parentalctrl/parentalctrlstatus_egypt.asp',
  parentalData: 'html/bbsp/common/parentalctrlinfo.asp',
  manage: 'html/ssmp/devicemanagement/devicemanagement.asp',
}
const SEC = 'InternetGatewayDevice.X_HW_Security'
const QUEUE = 'InternetGatewayDevice.QueueManagement'
const TEMPLATE = `${SEC}.ParentalCtrl.Templates.1`
const MAIN_SSIDS = ['1', '5'] // instance 1 is 2.4 GHz, 5 is 5 GHz
const MAX_BLOCKED = 8

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').replace('%', '').trim())
  return s && Number.isFinite(n) ? n : undefined
}
const safeName = (s: string) => s.replace(/[^\w .-]/g, '').slice(0, 31) || 'Device'
const ssidBand = (inst: string): Band => (Number(inst) >= 5 ? '5' : '2.4')

export class HuaweiOnt implements Driver {
  readonly family = 'huawei-ont'
  http: RouterHttp
  #creds: Credentials | null = null

  constructor(http: RouterHttp) {
    this.http = http
  }

  // ---- session

  async login(c: Credentials) {
    this.#creds = null
    const lock = await this.lockState()
    if (lock.lockedSec > 0) throw new RouterError('locked', 'Too many wrong passwords. The router is locked for now.', { seconds: lock.lockedSec })
    const token = (await this.http.request('/asp/GetRandCount.asp', { method: 'POST', form: '' })).text.trim()
    this.http.cookies.clear()
    this.http.cookies.set('Cookie', 'body:Language:english:id=-1')
    await this.http.request('/login.cgi', {
      form: { UserName: c.username, PassWord: Buffer.from(c.password, 'utf8').toString('base64'), Language: 'english', 'x.X_HW_Token': token },
    })
    if (!/sid=/.test(this.http.cookies.get('Cookie') ?? '')) {
      this.http.cookies.clear()
      const after = await this.lockState()
      if (after.lockedSec > 0) throw new RouterError('locked', 'Wrong username or password, and the router is now locked.', { seconds: after.lockedSec })
      throw new RouterError('bad_credentials', 'Wrong username or password.', { attemptsLeft: after.attemptsLeft })
    }
    this.#creds = c
  }

  async lockState() {
    const v = vars((await this.http.request('/', { headers: { Cookie: '' } })).text)
    return {
      lockedSec: Number(v.LockLeftTime ?? 0),
      attemptsLeft: Math.max(0, Number(v.errloginlockNum ?? 3) - Number(v.LoginTimes ?? 0)),
    }
  }

  async logout() {
    if (!this.#creds) return
    this.#creds = null
    const token = (await this.http.request('html/ssmp/common/GetRandToken.asp', { method: 'POST', form: '' })).text.trim()
    await this.http.request('/logout.cgi?RequestFile=html/logout.html', { form: { 'x.X_HW_Token': token } })
    this.http.cookies.clear()
  }

  #expired(r: Reply) {
    return r.status === 403 || r.status === 302 || /function GetRandCnt|\/login\.asp/.test(r.text.slice(0, 6000))
  }

  /** Authenticated request. Signs in again once if the router dropped the session, never retrying a refused password. */
  async page(path: string, form?: Record<string, string> | '', headers?: Record<string, string>): Promise<string> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    const send = () => this.http.request(path, form === undefined ? { headers } : { method: 'POST', form, headers })
    let r = await send()
    if (this.#expired(r)) {
      await this.login(this.#creds)
      r = await send()
      if (this.#expired(r)) throw new RouterError('expired', `The router refused ${path.split('?')[0]}.`)
    }
    if (r.status >= 400) throw new RouterError('unsupported', `The router has no ${path.split('?')[0]} page.`, { status: r.status })
    return r.text
  }

  #token(html: string) {
    return html.match(/id="hwonttoken"[^>]*value="([0-9a-f]+)"/i)?.[1] ?? html.match(/value="([0-9a-f]+)"[^>]*id="hwonttoken"/i)?.[1]
  }

  /** One write. Tokens are single use, so each call reads a fresh one from the page it acts on. */
  async write(verb: 'set' | 'add' | 'del', page: string, targets: Record<string, string>, fields: Record<string, string>) {
    const token = this.#token(await this.page(page)) ?? (await this.page('html/ssmp/common/GetRandToken.asp', '')).trim()
    if (!/^[0-9a-f]{16,}$/i.test(token)) throw new RouterError('rejected', 'The router did not issue a write token.')
    const query = [...Object.entries(targets).map(([k, v]) => `${k}=${v}`), `RequestFile=${page}`].join('&')
    const dir = page.slice(0, page.lastIndexOf('/'))
    const r = await this.http.request(`/${dir}/${verb}.cgi?${query}`, {
      form: { ...fields, 'x.X_HW_Token': token },
      headers: { Referer: `${this.http.origin}/${page}` },
      timeoutMs: 35_000,
    })
    const err = r.text.match(/err(?:or)?Code\s*=\s*['"]?(0x[0-9a-f]+|\d+)/i)?.[1]
    if (r.status >= 400 || (err && Number(err) !== 0)) {
      throw new RouterError('rejected', 'The router rejected the change.', { status: r.status, code: err })
    }
  }

  // ---- reads

  async info(): Promise<RouterInfo> {
    const t = await this.page(PAGE.info)
    const v = vars(t)
    const d = objects(t, 'stDeviceInfo')[0] ?? []
    return {
      vendor: 'Huawei', model: d[4] || v.ProductName || 'Huawei gateway', serial: d[1], hardware: d[2], firmware: d[3],
      mac: d[7], cpuPct: num(v.cpuUsed), memPct: num(v.memUsed), uptimeSec: num(v.dev_uptime),
    }
  }

  async devices(): Promise<Device[]> {
    const users = objects(await this.page(PAGE.devices, ''), 'USERDevice', 'USERDeviceNew')
    const stations = new Map(objects(await this.page(PAGE.stations, ''), 'stAssociatedDevice')
      .filter((a) => /^([0-9a-f]{2}[:-]?){6}$/i.test(a[1] ?? ''))
      .map((a) => [normMac(a[1]!), a]))
    const blocked = await this.#blockedMacs()
    const limits = await this.#limits().catch(() => new Map<string, { down?: number; up?: number }>())
    const out = new Map<string, Device>()
    for (const a of users) {
      if (!/^([0-9a-f]{2}[:-]?){6}$/i.test(a[2] ?? '')) continue
      const mac = normMac(a[2]!)
      const st = stations.get(mac)
      const inst = st?.[0]?.match(/WLANConfiguration\.(\d+)/)?.[1] ?? a[3]?.match(/^SSID(\d+)/)?.[1]
      const online = a[6]?.toLowerCase() === 'online'
      const lim = limits.get(mac)
      if (out.get(mac)?.online) continue
      out.set(mac, {
        mac, ip: a[1] ?? '', hostname: a[9] && a[9] !== '--' ? a[9] : '', online, blocked: blocked.has(mac),
        band: inst ? ssidBand(inst) : a[3]?.startsWith('LAN') ? 'lan' : 'unknown',
        ...(st && online ? { rssiDbm: num(st[5]) || undefined, linkMbps: num(st[4]), connectedSec: num(st[2]) } : {}),
        limitDownMbps: lim?.down, limitUpMbps: lim?.up,
      })
    }
    for (const [mac, name] of blocked) {
      if (!out.has(mac)) out.set(mac, { mac, ip: '', hostname: name, online: false, blocked: true, band: 'unknown' })
    }
    return [...out.values()]
  }

  async line(): Promise<LineStats> {
    const t = await this.page(PAGE.dsl)
    const a = objects(t, 'DSLInfo')[0] ?? []
    const r = records(t, 'DSLInfo')[0] ?? {}
    const pick = (re: RegExp) => num(Object.entries(r).find(([k]) => re.test(k))?.[1])
    return {
      kind: 'dsl', up: /up|showtime/i.test(a[1] ?? '') || (num(a[3]) ?? 0) > 0,
      upKbps: num(a[2]), downKbps: num(a[3]),
      maxUpKbps: pick(/up.*max/i), maxDownKbps: pick(/down.*max/i),
      snrUpDb: pick(/up.*(snr|noise|margin)/i), snrDownDb: pick(/down.*(snr|noise|margin)/i),
      attenuationUpDb: pick(/up.*atten/i), attenuationDownDb: pick(/down.*atten/i),
    }
  }

  async wan(): Promise<WanStatus> {
    const t = await this.page(PAGE.wan)
    let rx = 0, tx = 0
    for (const a of objects(t, 'WANStats')) { tx += num(a[2]) ?? 0; rx += num(a[6]) ?? 0 }
    return { connected: rx > 0, rxBytes: rx, txBytes: tx }
  }

  // ---- blocking

  async #filter(page: string) {
    const t = await this.page(page)
    const v = vars(t)
    const wifi = page === PAGE.wifiFilter
    return {
      enabled: v.enableFilter === '1',
      allowMode: v.Mode === '1',
      rules: objects(t, 'stMacFilter').filter((a) => a.length >= 3).map((a) => ({
        path: a[0]!, ssid: wifi ? a[1]! : '', name: (wifi ? a[2] : a[2]) ?? '', mac: normMac((wifi ? a[3] : a[1]) ?? ''),
      })),
    }
  }

  async #blockedMacs() {
    const out = new Map<string, string>()
    for (const page of [PAGE.wifiFilter, PAGE.lanFilter]) {
      const f = await this.#filter(page).catch((e) => { if (e.code === 'unsupported') return null; throw e })
      if (f?.enabled && !f.allowMode) for (const r of f.rules) out.set(r.mac, r.name)
    }
    return out
  }

  async setBlocked(rawMac: string, blocked: boolean, name: string) {
    const mac = normMac(rawMac)
    const wired = blocked && (await this.devices()).find((d) => d.mac === mac)?.band === 'lan'
    if (!blocked || !wired) await this.#applyFilter(PAGE.wifiFilter, `${SEC}.WLANMacFilter`, mac, blocked, name)
    if (!blocked || wired) await this.#applyFilter(PAGE.lanFilter, `${SEC}.MacFilter`, mac, blocked, name)
  }

  async #applyFilter(page: string, target: string, mac: string, blocked: boolean, name: string) {
    const wifi = page === PAGE.wifiFilter
    const right = wifi ? 'WlanMacFilterRight' : 'MacFilterRight'
    let f = await this.#filter(page)
    const mine = f.rules.filter((r) => r.mac === mac)
    if (!blocked) {
      if (!mine.length) return
      await this.write('del', page, { x: target }, Object.fromEntries(mine.map((r) => [r.path, ''])))
      f = await this.#filter(page)
      if (f.rules.some((r) => r.mac === mac)) throw new RouterError('rejected', 'The router still lists this device as blocked.')
      return
    }
    if (f.enabled && f.allowMode) throw new RouterError('rejected', 'The router filter is in allow-list mode, so blocking one device would do the opposite.')
    for (const ssid of wifi ? MAIN_SSIDS.map((i) => `SSID-${i}`) : ['']) {
      if (mine.some((r) => r.ssid === ssid)) continue
      if (f.rules.filter((r) => r.ssid === ssid).length >= MAX_BLOCKED) {
        throw new RouterError('limit_reached', `This router blocks at most ${MAX_BLOCKED} devices. Unblock one first.`, { max: MAX_BLOCKED })
      }
      await this.write('add', page, { x: target }, wifi
        ? { 'x.SourceMACAddress': mac, 'x.DeviceName': safeName(name), 'x.SSIDName': ssid, 'x.Enable': '1' }
        : { 'x.SourceMACAddress': mac, 'x.DeviceAlias': safeName(name) })
    }
    if (!f.enabled) await this.write('set', page, { x: SEC }, { [`x.${right}`]: '1' })
    f = await this.#filter(page)
    if (!f.enabled || !f.rules.some((r) => r.mac === mac)) throw new RouterError('rejected', 'The router accepted the block but did not save it.')
  }

  // ---- speed limits

  async #qos() {
    const t = await this.page(PAGE.qos)
    const band = objects(t, 'QosSmartEnableInfo')[0] ?? []
    return {
      enabled: band[1] === '1', upKbps: num(band[2]) ?? 0, downKbps: num(band[3]) ?? 0,
      policers: objects(t, 'QosSmartRateItem').filter((a) => a.length >= 4).map((a) => ({ id: a[0]!.split('.').pop()!, peak: num(a[2]) ?? 0, on: a[3] === '1' })),
      rules: objects(t, 'QosSmartItem').filter((a) => a.length >= 19).map((a) => ({ path: a[0]!, policer: a[16]!, src: a[17]!.toUpperCase(), dst: a[18]!.toUpperCase() })),
    }
  }

  async #limits() {
    const q = await this.#qos()
    const rate = new Map(q.policers.map((p) => [p.id, p.peak / 1e6]))
    const out = new Map<string, { down?: number; up?: number }>()
    for (const r of q.rules) {
      const mbps = rate.get(r.policer)
      if (!mbps) continue
      if (r.dst) out.set(r.dst, { ...out.get(r.dst), down: mbps })
      if (r.src) out.set(r.src, { ...out.get(r.src), up: mbps })
    }
    return out
  }

  async setLimit(rawMac: string, limit: { downMbps?: number; upMbps?: number }) {
    const mac = normMac(rawMac)
    let q = await this.#qos()
    const mine = q.rules.filter((r) => r.src === mac || r.dst === mac)
    if (mine.length) await this.write('del', PAGE.qos, {}, Object.fromEntries(mine.map((r) => [r.path, ''])))
    if (!limit.downMbps && !limit.upMbps) return
    if (!q.enabled || !q.upKbps || !q.downKbps) {
      const l = await this.line()
      if (!l.downKbps || !l.upKbps) throw new RouterError('rejected', 'Speed limits need the line speed, and the line is down.')
      await this.write('set', PAGE.qos, { z: QUEUE }, { 'z.X_HW_Bandwidth': String(l.upKbps), 'z.X_HW_Down_Bandwidth': String(l.downKbps) })
    }
    for (const [mbps, field] of [[limit.downMbps, 'DestMACAddress'], [limit.upMbps, 'SourceMACAddress']] as const) {
      if (!mbps) continue
      const bps = String(Math.max(64_000, Math.round(mbps * 1000) * 1000))
      const find = async () => (await this.#qos()).policers.find((p) => p.on && String(p.peak) === bps)
      let policer = await find()
      if (!policer) {
        await this.write('add', PAGE.qos, { y: `${QUEUE}.Policer` }, {
          'y.CommittedRate': bps, 'y.CommittedBurstSize': bps, 'y.PeakRate': bps, 'y.PeakBurstSize': bps, 'y.PolicerEnable': '1',
        })
        policer = await find()
        if (!policer) throw new RouterError('rejected', 'The router did not save the speed limit.')
      }
      await this.write('add', PAGE.qos, { x: `${QUEUE}.Classification` }, {
        'x.X_HW_Dircetion': 'inbound', 'x.ClassInterface': 'ALLLAN', 'x.SourceMACAddress': '', 'x.DestMACAddress': '',
        'x.DestIP': '', 'x.DestMask': '', 'x.SourceIP': '', 'x.SourceMask': '', 'x.Protocol': '-1', 'x.DestPort': '-1',
        'x.DestPortRangeMax': '-1', 'x.SourcePort': '-1', 'x.SourcePortRangeMax': '-1', 'x.DSCPMark': '-1',
        'x.EthernetPriorityMark': '-1', 'x.X_HW_OutHardwareQueue': '0', 'x.ClassPolicer': policer.id, [`x.${field}`]: mac,
      })
    }
    q = await this.#qos()
    if (!q.rules.some((r) => r.src === mac || r.dst === mac)) throw new RouterError('rejected', 'The router did not save the speed limit.')
  }

  // ---- maintenance

  async reboot() {
    await this.write('set', PAGE.manage, { x: 'InternetGatewayDevice.X_HW_DEBUG.SMP.DM.ResetBoard' }, {})
      .catch((e: RouterError) => { if (e.code !== 'unreachable') throw e }) // it often hangs up while restarting
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: '/index.asp' }
  }
}

export const huaweiOnt: Family = {
  id: 'huawei-ont',
  models: ['DN8245V-56', 'DN8245V-70', 'HG8245H', 'HG8245Q2', 'HG8245H5', 'EG8145V5'],
  detect: ({ text }) => (/GetRandCount\.asp|function GetRandCnt/.test(text) ? vars(text).ProductName || 'Huawei gateway' : null),
  create: (http) => new HuaweiOnt(http),
}
