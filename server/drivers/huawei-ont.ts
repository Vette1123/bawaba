import type { Family } from './registry.ts'
import { RouterHttp, type Reply } from './http.ts'
import { objects, records, vars } from './jsdata.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type LineStats, type RouterInfo,
  type Toggle, type WanStatus, type WifiNetwork, type WifiPatch,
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
  wlan: 'html/amp/wlanbasic/WlanBasic.asp',
  wlanList: 'html/amp/common/wlan_list.asp',
  radio: 'html/amp/wlanadv/WlanAdvance.asp',
  radioData: 'html/amp/wlanadv/wlanadvance_com_api.asp',
  channels: 'html/amp/common/WlanChannel.asp',
  dhcp: 'html/bbsp/dhcpservercfg/dhcp2.asp',
  upnp: 'html/bbsp/upnp/upnp.asp',
}
const LAN = 'InternetGatewayDevice.LANDevice.1'
/** What the router's own page sends for each choice. */
const SECURITY: Record<string, Record<string, string>> = {
  WPA2: { 'y.BeaconType': '11i', 'y.IEEE11iAuthenticationMode': 'PSKAuthentication', 'y.IEEE11iEncryptionModes': 'AESEncryption' },
  'WPA/WPA2': { 'y.BeaconType': 'WPAand11i', 'y.X_HW_WPAand11iAuthenticationMode': 'PSKAuthentication', 'y.X_HW_WPAand11iEncryptionModes': 'TKIPandAESEncryption' },
}
const BEACON: Record<string, string> = { '11i': 'WPA2', WPAand11i: 'WPA/WPA2' }
/** Channel width in MHz, as this family numbers it. */
const WIDTH: Record<string, string> = { '20': '1', '20/40': '0', '40': '2', '20/40/80': '3' }
const SEC = 'InternetGatewayDevice.X_HW_Security'
const QUEUE = 'InternetGatewayDevice.QueueManagement'
const TEMPLATE = `${SEC}.ParentalCtrl.Templates.1`
const MAIN_SSIDS = ['1', '5'] // instance 1 is 2.4 GHz, 5 is 5 GHz
const MAX_BLOCKED = 8
/** How long a change may take to show. Tests shorten it. */
export const CONFIRM = { tries: 9, waitMs: 4000 }

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').replace('%', '').trim())
  return s && Number.isFinite(n) ? n : undefined
}
/** Did `at` happen in the last `ms`? A clock set back counts as no, so nothing waits for it to catch up. */
const within = (at: number, ms: number) => { const d = Date.now() - at; return d >= 0 && d < ms }
const MAC = /^([0-9a-f]{2}[:-]?){6}$/i
/** The router keeps signal levels in tenths of a dB and divides them on its own page. */
const tenths = (n: number | undefined) => (n === undefined ? undefined : n / 10)
/** This router has no such page. A page that only failed to load says nothing about what is on it. */
const absent = (e: RouterError) => { if (e.code === 'unsupported' && Number(e.detail.status) < 500) return null; throw e }
const safeName = (s: string) => s.replace(/[^\w .-]/g, '').slice(0, 31) || 'Device'
const ssidBand = (inst: string): Band => (Number(inst) >= 5 ? '5' : '2.4')

export class HuaweiOnt implements Driver {
  readonly family = 'huawei-ont'
  http: RouterHttp
  #creds: Credentials | null = null
  #signingIn: Promise<void> | null = null
  #signedInAt = 0
  #session = 0
  /** Since when someone else is using the router's one session. */
  #heldAt = 0
  /** Pages this account may not open. The router answers 403 for these exactly as it does for a lost session. */
  #denied = new Set<string>()
  #rules: { at: number; blocked: Map<string, string>; limits: Map<string, { down?: number; up?: number }> } | null = null

  constructor(http: RouterHttp) {
    this.http = http
  }

  // ---- session

  async login(c: Credentials) {
    const worked = c.known || c === this.#creds // this password was accepted before
    const before = await this.lockState()
    if (before.lockedSec > 0) throw new RouterError('locked', 'Too many wrong passwords. The router is locked for now.', { seconds: before.lockedSec })
    // Someone is already mistyping it. An automatic try must never be the one that locks the router.
    if (worked && before.attemptsLeft < 2) throw this.#busy()
    const token = (await this.http.request('/asp/GetRandCount.asp', { method: 'POST', form: '' })).text.trim()
    this.http.cookies.clear()
    this.http.cookies.set('Cookie', 'body:Language:english:id=-1')
    await this.http.request('/login.cgi', {
      form: { UserName: c.username, PassWord: Buffer.from(c.password, 'utf8').toString('base64'), Language: 'english', 'x.X_HW_Token': token },
    })
    if (!/sid=/.test(this.http.cookies.get('Cookie') ?? '')) {
      this.http.cookies.clear()
      const after = await this.lockState()
      // Refused without counting a miss: the password is fine, another admin holds the session.
      const counted = !after.counts || after.attemptsLeft < before.attemptsLeft
      if (worked && !after.lockedSec && !counted) throw this.#busy()
      this.#creds = null
      if (after.lockedSec > 0) throw new RouterError('locked', 'Wrong username or password, and the router is now locked.', { seconds: after.lockedSec })
      throw new RouterError('bad_credentials', 'Wrong username or password.', { attemptsLeft: after.attemptsLeft, counted })
    }
    this.#creds = c
    this.#signedInAt = Date.now()
    this.#session++
    this.#denied.clear()
  }

  #busy() {
    if (!within(this.#heldAt, 120_000)) this.#heldAt = Date.now() // asking again does not push the return back
    return new RouterError('session_busy', 'Someone else is signed in to the router. Bawaba will try again in two minutes.')
  }

  /** One sign-in however many requests notice the lost session, and never a tug of war with a person on the router's own page. */
  #again() {
    return (this.#signingIn ??= (async () => {
      if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
      if (within(this.#heldAt, 120_000) || within(this.#signedInAt, 30_000)) throw this.#busy()
      await this.login(this.#creds)
    })().finally(() => { this.#signingIn = null }))
  }

  async lockState() {
    const v = vars((await this.http.request('/', { headers: { Cookie: '' } })).text)
    return {
      lockedSec: Number(v.LockLeftTime ?? 0),
      attemptsLeft: Math.max(0, Number(v.errloginlockNum ?? 3) - Number(v.LoginTimes ?? 0)),
      /** Without its counter of misses, every refusal has to be taken for one. */
      counts: v.LoginTimes !== undefined,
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
    const name = path.split('?')[0]!
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    const closed = () => new RouterError('unsupported', `The router does not open ${name} for this account.`, { status: 403 })
    if (this.#denied.has(name)) throw closed()
    const send = () => this.http.request(path, form === undefined ? { headers } : { method: 'POST', form, headers })
    await this.#signingIn
    const session = this.#session
    let r = await send()
    if (r.status === 403 && (await this.#alive()) && session === this.#session) {
      r = await send() // one stray refusal must not close a page for good
      if (r.status === 403 && session === this.#session) {
        this.#denied.add(name)
        throw closed()
      }
    }
    if (this.#expired(r)) {
      if (session === this.#session) await this.#again()
      r = await send()
      if (this.#expired(r)) throw new RouterError('expired', `The router refused ${name}.`)
    }
    if (r.status >= 400) throw new RouterError('unsupported', `The router has no ${name} page.`, { status: r.status })
    return r.text
  }

  /** The session still opens a page every account can see, so a 403 elsewhere is about that page. */
  async #alive() {
    return !this.#expired(await this.http.request(PAGE.devices, { method: 'POST', form: '' }))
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
    this.#rules = null // before asking: a change whose answer gets lost may still have happened
    const r = await this.http.request(`/${dir}/${verb}.cgi?${query}`, {
      form: { ...fields, 'x.X_HW_Token': token },
      headers: { Referer: `${this.http.origin}/${page}` },
      timeoutMs: 35_000,
    })
    if (/function GetRandCnt|\/login\.asp/.test(r.text.slice(0, 6000)) || (r.status === 302 && /login/i.test(String(r.headers.location)))) {
      throw new RouterError('expired', 'The router signed Bawaba out before it took the change.')
    }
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
      .filter((a) => MAC.test(a[1] ?? ''))
      .map((a) => [normMac(a[1]!), a]))
    // These three pages rarely change and are slow to build, so the weak router gets asked twice a minute, or right after a change.
    if (!this.#rules || !within(this.#rules.at, 30_000)) {
      const blocked = await this.#blockedMacs()
      this.#rules = { blocked, limits: (await this.#limits().catch(absent)) ?? new Map(), at: Date.now() }
    }
    const { blocked, limits } = this.#rules
    const out = new Map<string, Device>()
    for (const a of users) {
      if (!MAC.test(a[2] ?? '')) continue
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
      snrUpDb: tenths(pick(/up.*(snr|noise|margin)/i)), snrDownDb: tenths(pick(/down.*(snr|noise|margin)/i)),
      attenuationUpDb: tenths(pick(/up.*atten/i)), attenuationDownDb: tenths(pick(/down.*atten/i)),
    }
  }

  async wan(): Promise<WanStatus> {
    const t = await this.page(PAGE.wan)
    let rx = 0, tx = 0
    for (const a of objects(t, 'WANStats')) { tx += num(a[2]) ?? 0; rx += num(a[6]) ?? 0 }
    return { connected: rx > 0, rxBytes: rx, txBytes: tx }
  }

  // ---- Wi-Fi

  #allowed = new Map<string, number[]>()

  /** The router's own answer to which channels it may use at this width. */
  async #channels(band: Band, country: string, standard: string, width: string) {
    const ask = { freq: band === '5' ? '5G' : '2G', country, standard, width }
    const key = JSON.stringify(ask)
    if (!this.#allowed.has(key)) {
      const t = await this.page(`${PAGE.channels}?&1=1`, ask).catch(absent)
      this.#allowed.set(key, (t?.match(/^[\s\uFEFF]*([\d,\s]+)/)?.[1] ?? '').split(',').map(Number).filter((n) => n > 0))
    }
    return this.#allowed.get(key)!
  }

  async #wlans() {
    const [basic, radio, lists] = [await this.page(PAGE.wlan), await this.page(PAGE.radioData), await this.page(PAGE.wlanList)]
    const by = (t: string, ctor: string) => (domain: string) => records(t, ctor).find((x) => x.domain === domain)
    const theirs = new Set(records(lists, 'stIspWlan').map((x) => x.SSID_IDX)) // WE's own hotspots, not the owner's
    const on = by(lists, 'stWlanEnable')(LAN)?.enable !== '0'
    return records(basic, 'stWlan').filter((x) => /\.\d+$/.test(x.domain ?? '')).map((x) => ({
      ...x, on, id: x.domain!.split('.').pop()!, radio: by(radio, 'stWlanWifi')(x.domain!) ?? {},
      key: by(basic, 'stPreSharedKey')(`${x.domain}.PreSharedKey.1`)?.psk, wps: by(basic, 'stWpsPin')(`${x.domain}.WPS`)?.Enable,
    } as Record<string, string> & { on: boolean; id: string; radio: Record<string, string>; key?: string; wps?: string })).filter((x) => !theirs.has(x.id))
  }

  async wifi(): Promise<WifiNetwork[]> {
    const out: WifiNetwork[] = []
    for (const w of await this.#wlans()) {
      const band = ssidBand(w.id) as '2.4' | '5'
      const open = w.BeaconType === 'Basic' && w.BasicEncryptionModes === 'None'
      const security = open ? 'Open' : w.BeaconType === 'Basic' ? 'WEP' : BEACON[w.BeaconType!] ?? w.BeaconType!
      const channel = w.radio.AutoChannelEnable === '1' ? 0 : num(w.radio.Channel)
      const width = Object.keys(WIDTH).find((k) => WIDTH[k] === w.radio.X_HW_HT20)
      const allowed = await this.#channels(band, w.radio.RegulatoryDomain ?? 'EG', w.radio.X_HW_Standard ?? '', w.radio.X_HW_HT20 ?? '')
      out.push({
        id: w.id, band, ssid: w.ssid ?? '', enabled: w.on && w.enable === '1', hidden: w.wlHide === '0',
        password: open || !w.key || /^\*+$/.test(w.key) ? undefined : w.key,
        security, securityOptions: [...new Set([security, ...Object.keys(SECURITY)])],
        channel, channelOptions: allowed.length ? [...new Set([0, ...allowed, channel ?? 0])].sort((a, b) => a - b) : undefined,
        width, widthOptions: width ? ['20', '20/40', '40', ...(band === '5' ? ['20/40/80'] : [])] : undefined,
        powerPct: num(w.radio.TransmitPower), maxClients: num(w.DeviceNum), wps: w.wps === undefined ? undefined : w.wps === '1',
      })
    }
    return out
  }

  async setWifi(id: string, patch: WifiPatch) {
    const all = await this.#wlans()
    const w = all.find((x) => x.id === id)
    if (!w) throw new RouterError('invalid', 'No such Wi-Fi network.')
    const { ssid, enabled, hidden, password, security, channel, width, powerPct, maxClients, wps } = patch
    if (security !== undefined && !(security in SECURITY)) throw new RouterError('invalid', 'Bawaba can set WPA2 or WPA/WPA2 on this router.')
    if (width !== undefined && !(width in WIDTH)) throw new RouterError('invalid', 'Unknown channel width.')
    if (password !== undefined && w.BeaconType === 'Basic' && !security) throw new RouterError('invalid', 'This network is open. Choose WPA2 together with the password.')
    if (channel) {
      const country = w.radio.RegulatoryDomain ?? 'EG', ht = width ? WIDTH[width]! : w.radio.X_HW_HT20 ?? ''
      const allowed = await this.#channels(ssidBand(id), country, w.radio.X_HW_Standard ?? '', ht)
      if (allowed.length && !allowed.includes(channel)) throw new RouterError('invalid', `This router cannot use channel ${channel} here.`)
    }

    // Channel, width and power belong to the band. The router keeps them on the band's first network.
    const main = all.find((x) => ssidBand(x.id) === ssidBand(id))!
    const radio: Record<string, string> = {
      ...(channel !== undefined && { 'y.Channel': String(channel), 'y.AutoChannelEnable': channel ? '0' : '1' }),
      ...(width !== undefined && { 'y.X_HW_HT20': WIDTH[width]! }),
      ...(powerPct !== undefined && { 'y.TransmitPower': String(powerPct) }),
    }
    const basic: Record<string, string> = {
      ...(ssid !== undefined && { 'y.SSID': ssid }), ...(hidden !== undefined && { 'y.SSIDAdvertisementEnabled': hidden ? '0' : '1' }),
      ...(enabled !== undefined && { 'y.Enable': enabled ? '1' : '0' }), ...(maxClients !== undefined && { 'y.X_HW_AssociateNum': String(maxClients) }),
      ...(security && SECURITY[security]),
    }
    const targets: Record<string, string> = { ...(Object.keys(basic).length && { y: w.domain! }) }
    if (password !== undefined) { targets.k = `${w.domain}.PreSharedKey.1`; basic['k.PreSharedKey'] = password }
    if (wps !== undefined) { targets.z = `${w.domain}.WPS`; basic['z.Enable'] = wps ? '1' : '0' }

    const wanted = { ssid, enabled, hidden, password, security, channel, width, powerPct, maxClients, wps }
    const saved = async () => {
      const now = (await this.wifi()).find((x) => x.id === id)
      return !!now && Object.entries(wanted).every(([k, v]) => v === undefined || now[k as keyof typeof wanted] === v || (k === 'password' && !now.password))
    }
    if (enabled && !w.on) await this.#lossy(() => this.write('set', PAGE.wlan, { y: LAN }, { 'y.X_HW_WlanEnable': '1' }))
    const radioTaken = Object.keys(radio).length ? await this.#lossy(() => this.write('set', PAGE.radio, { y: main.domain! }, radio)) : true
    const basicTaken = Object.keys(basic).length ? await this.#lossy(() => this.write('set', PAGE.wlan, targets, basic)) : true
    await this.#confirm(saved, radioTaken && basicTaken, 'The router accepted the Wi-Fi change but did not save it.')
  }

  /** A Wi-Fi restart can cut the answer off. False then: the change may or may not have happened. */
  async #lossy(change: () => Promise<void>) {
    try { await change(); return true } catch (e) {
      if (e instanceof RouterError && e.code === 'unreachable') return false
      throw e
    }
  }

  /** Reads back until the change shows. The radio needs a while, and this Mac may be off the Wi-Fi meanwhile. */
  async #confirm(saved: () => Promise<boolean>, taken: boolean, message: string) {
    let gone: unknown = null
    for (let i = 0; i < CONFIRM.tries; i++) {
      if (i) await new Promise((r) => setTimeout(r, CONFIRM.waitMs))
      try {
        if (await saved()) return
        gone = null
      } catch (e) {
        if (!(e instanceof RouterError) || !['unreachable', 'expired', 'session_busy'].includes(e.code)) throw e
        gone = e
      }
    }
    // The router said yes and then this Mac lost the Wi-Fi it just renamed: that is the change working.
    if (gone && taken) return
    throw gone ?? new RouterError('rejected', message)
  }

  // ---- home network

  async lan(): Promise<LanSettings> {
    const t = await this.page(PAGE.dhcp)
    const d = records(t, 'dhcpmainst').find((x) => x.domain) ?? {}
    const own = records(t, 'stipaddr').find((x) => x.domain) ?? {}
    const dns = (d.MainDNS || d.DNSServers || '').split(',').map((x) => x.trim()).filter((x) => x && x !== '0.0.0.0')
    return {
      routerIp: own.ipaddr ?? '', subnet: own.subnetmask ?? '', dhcpEnabled: d.enable === '1', rangeStart: d.startip ?? '', rangeEnd: d.endip ?? '',
      leaseSec: num(d.leasetime), dnsAuto: !dns.length, dns,
    }
  }

  async setLan(patch: LanPatch) {
    const now = await this.lan()
    if (!now.routerIp) throw new RouterError('unsupported', 'The router did not show its network settings.')
    const dns = patch.dnsAuto === true ? [] : patch.dns?.slice(0, 2)
    if (patch.dnsAuto === false && !dns?.length && now.dnsAuto) throw new RouterError('invalid', 'Choose at least one DNS server.')
    const next = { ...now, ...patch }
    if (patch.rangeStart !== undefined || patch.rangeEnd !== undefined) {
      const n = (ip: string) => ip.split('.').reduce((sum, x) => sum * 256 + Number(x), 0)
      const mask = n(now.subnet), net = (ip: string) => (n(ip) & mask) >>> 0
      const [from, to, own] = [n(next.rangeStart), n(next.rangeEnd), n(now.routerIp)]
      if (net(next.rangeStart) !== net(now.routerIp) || net(next.rangeEnd) !== net(now.routerIp) || from > to || (own >= from && own <= to)) {
        throw new RouterError('invalid', `The addresses must be in the router's network and leave out ${now.routerIp}.`)
      }
    }
    const fields: Record<string, string> = {
      ...(dns && { 'z.X_HW_DNSList': dns.join(',') }), ...(patch.dhcpEnabled !== undefined && { 'z.DHCPServerEnable': patch.dhcpEnabled ? '1' : '0' }),
      ...(patch.rangeStart !== undefined && { 'z.MinAddress': patch.rangeStart }), ...(patch.rangeEnd !== undefined && { 'z.MaxAddress': patch.rangeEnd }),
      ...(patch.leaseSec !== undefined && { 'z.DHCPLeaseTime': String(patch.leaseSec) }),
    }
    if (!Object.keys(fields).length) return
    const taken = await this.#lossy(() => this.write('set', PAGE.dhcp, { z: `${LAN}.LANHostConfigManagement` }, fields))
    await this.#confirm(async () => {
      const got = await this.lan()
      return (!dns || got.dns.join() === dns.join()) && (['dhcpEnabled', 'rangeStart', 'rangeEnd', 'leaseSec'] as const).every((k) => patch[k] === undefined || got[k] === patch[k])
    }, taken, 'The router accepted the change but did not save it.')
  }

  async toggles(): Promise<Toggle[]> {
    const t = await this.page(PAGE.upnp).catch(absent)
    const on = t?.match(/enblMainUpnp\s*=\s*['"]([01])['"]/)?.[1]
    return on ? [{ id: 'upnp', value: on, options: ['0', '1'] }] : []
  }

  async setToggle(id: string, value: string) {
    if (id !== 'upnp' || !['0', '1'].includes(value)) throw new RouterError('invalid', 'No such switch.')
    const root = 'InternetGatewayDevice.X_HW_'
    await this.write('set', PAGE.upnp, { x: `${root}MainUPnP`, y: `${root}SlvUPnP` }, { 'x.Enable': value, 'y.Enable': value })
    if ((await this.toggles())[0]?.value !== value) throw new RouterError('rejected', 'The router accepted the change but did not save it.')
  }

  // ---- blocking

  async #filter(page: string) {
    const t = await this.page(page)
    const v = vars(t)
    const wifi = page === PAGE.wifiFilter
    return {
      page, wifi, target: `${SEC}.${wifi ? 'WLANMacFilter' : 'MacFilter'}`,
      /** The page really told us its state, so acting on it is not a guess. */
      understood: /^[01]$/.test(v.enableFilter ?? '') && /^[01]$/.test(v.Mode ?? ''),
      enabled: v.enableFilter === '1',
      allowMode: v.Mode === '1',
      // The page's own script also builds blank rows for its form.
      rules: objects(t, 'stMacFilter').filter((a) => MAC.test((wifi ? a[3] : a[1]) ?? '')).map((a) => ({
        path: a[0]!, ssid: wifi ? a[1]! : '', name: a[2] ?? '', mac: normMac((wifi ? a[3] : a[1])!),
      })),
    }
  }

  async #blockedMacs() {
    const out = new Map<string, string>()
    for (const page of [PAGE.wifiFilter, PAGE.lanFilter]) {
      const f = await this.#filter(page).catch(absent)
      if (f?.enabled && !f.allowMode) for (const r of f.rules) out.set(r.mac, r.name)
    }
    return out
  }

  async setBlocked(rawMac: string, blocked: boolean, name: string) {
    const mac = normMac(rawMac)
    if (!blocked) {
      for (const page of [PAGE.wifiFilter, PAGE.lanFilter]) await this.#unlist(page, (r) => r.mac === mac)
      return
    }
    const band = (await this.devices()).find((d) => d.mac === mac)?.band ?? 'unknown'
    const pages = band === 'lan' ? [PAGE.lanFilter] : band === 'unknown' ? [PAGE.wifiFilter, PAGE.lanFilter] : [PAGE.wifiFilter]
    // Everything is checked before the first write, so a refusal leaves the router as it was.
    const plan = []
    for (const page of pages) {
      const f = await this.#filter(page)
      if (!f.understood) throw new RouterError('rejected', 'Bawaba could not read this router\'s device filter, so it changed nothing.', { why: 'unread' })
      if (f.allowMode) throw new RouterError('rejected', 'The router\'s device filter is set to let in only the devices on its list. Blocking one now could cut off everyone else, so nothing was changed.', { why: 'allow_list' })
      const asleep = f.enabled ? undefined : f.rules.find((r) => r.mac !== mac)
      if (asleep) throw new RouterError('rejected', `The router's device filter is off but still lists ${asleep.name || asleep.mac}. Turning it on would cut that device too, so nothing was changed. Clear the old list on the router page first.`, { why: 'sleeping_block', name: asleep.name || asleep.mac })
      const slots = (f.wifi ? MAIN_SSIDS.map((i) => `SSID-${i}`) : ['']).filter((ssid) => !f.rules.some((r) => r.mac === mac && r.ssid === ssid))
      if (slots.some((ssid) => f.rules.filter((r) => r.ssid === ssid).length >= MAX_BLOCKED)) {
        throw new RouterError('limit_reached', `This router blocks at most ${MAX_BLOCKED} devices. Unblock one first.`, { max: MAX_BLOCKED })
      }
      plan.push({ f, slots })
    }
    try {
      for (const { f, slots } of plan) {
        for (const ssid of slots) {
          await this.write('add', f.page, { x: f.target }, f.wifi
            ? { 'x.SourceMACAddress': mac, 'x.DeviceName': safeName(name), 'x.SSIDName': ssid, 'x.Enable': '1' }
            : { 'x.SourceMACAddress': mac, 'x.DeviceAlias': safeName(name) })
        }
        if (!f.enabled) await this.write('set', f.page, { x: SEC }, { [`x.${f.wifi ? 'WlanMacFilterRight' : 'MacFilterRight'}`]: '1' })
        const now = await this.#filter(f.page)
        if (!now.enabled || !now.rules.some((r) => r.mac === mac)) throw new RouterError('rejected', 'The router accepted the block but did not save it.')
      }
    } catch (e) {
      const had = new Set(plan.flatMap(({ f }) => f.rules.map((r) => r.path)))
      for (const { f } of plan) await this.#unlist(f.page, (r) => r.mac === mac && !had.has(r.path)).catch(() => {})
      throw e
    }
  }

  async #unlist(page: string, which: (r: { mac: string; path: string }) => boolean) {
    const f = await this.#filter(page).catch(absent)
    const gone = f?.rules.filter(which) ?? []
    if (!gone.length) return
    await this.write('del', page, { x: f!.target }, Object.fromEntries(gone.map((r) => [r.path, ''])))
    if ((await this.#filter(page)).rules.some(which)) throw new RouterError('rejected', 'The router still lists this device as blocked.')
  }

  // ---- speed limits

  async #qos() {
    const t = await this.page(PAGE.qos)
    const band = objects(t, 'QosSmartEnableInfo')[0] ?? []
    return {
      /** Newer firmware has no speed ceiling for the whole house, so there is none to set before limiting one device. */
      noCeiling: vars(t).QosBandLimitFlag === '1',
      understood: /^[01]$/.test(band[1] ?? ''), enabled: band[1] === '1', upKbps: num(band[2]) ?? 0, downKbps: num(band[3]) ?? 0,
      policers: objects(t, 'QosSmartRateItem').filter((a) => a.length >= 4 && a[0]).map((a) => ({ id: a[0]!.split('.').pop()!, peak: num(a[2]) ?? 0, on: a[3] === '1' })),
      rules: objects(t, 'QosSmartItem').filter((a) => a.length >= 19 && a[0]).map((a) => ({ path: a[0]!, policer: a[16]!, src: a[17]!.toUpperCase(), dst: a[18]!.toUpperCase() })),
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
    const q = await this.#qos()
    const ours = (r: { src: string; dst: string }) => r.src === mac || r.dst === mac
    const old = q.rules.filter(ours)
    const want = ([[limit.downMbps, 'DestMACAddress'], [limit.upMbps, 'SourceMACAddress']] as const).filter(([mbps]) => mbps)
    if (want.length && !(q.enabled && (q.noCeiling || (q.upKbps && q.downKbps)))) {
      if (!q.understood) throw new RouterError('rejected', 'Bawaba could not read this router\'s speed control, so it changed nothing.', { why: 'unread' })
      if (!q.enabled && q.rules.some((r) => !ours(r) && Number(r.policer) >= 0)) throw new RouterError('rejected', 'The router\'s speed control is off but still holds old rules. Turning it on would slow those devices too, so nothing was changed. Clear them on the router page first.', { why: 'sleeping_limit' })
      const l = await this.line()
      if (!l.downKbps || !l.upKbps) throw new RouterError('rejected', 'Speed limits need the line speed, and the line is down.')
      // The whole house shares this ceiling, so it goes at the most the line could ever reach, never at today's speed.
      await this.write('set', PAGE.qos, { z: QUEUE }, {
        'z.X_HW_Bandwidth': String(Math.max(l.upKbps, l.maxUpKbps ?? 0)), 'z.X_HW_Down_Bandwidth': String(Math.max(l.downKbps, l.maxDownKbps ?? 0)),
      })
    }
    if (old.length) await this.#unlimit(old)
    try {
      for (const [mbps, field] of want) await this.#limitTo(await this.#policer(Math.max(64_000, Math.round(mbps! * 1000) * 1000)), field, mac)
      if (want.length && !(await this.#qos()).rules.some(ours)) throw new RouterError('rejected', 'The router did not save the speed limit.')
    } catch (e) {
      // Back to what this device had before.
      const half = (await this.#qos().catch(() => null))?.rules.filter(ours) ?? []
      if (half.length) await this.#unlimit(half).catch(() => {})
      for (const r of old) await this.#limitTo(r.policer, r.dst ? 'DestMACAddress' : 'SourceMACAddress', mac).catch(() => {})
      throw e
    }
  }

  #unlimit(rules: { path: string }[]) {
    return this.write('del', PAGE.qos, {}, Object.fromEntries(rules.map((r) => [r.path, ''])))
  }

  /** A rate of its own: two devices on one policer would share that speed between them. */
  async #policer(bps: number): Promise<string> {
    const free = async () => {
      const q = await this.#qos()
      return q.policers.find((p) => p.on && p.peak === bps && !q.rules.some((r) => r.policer === p.id))?.id
    }
    const spare = await free()
    if (spare) return spare
    const b = String(bps)
    await this.write('add', PAGE.qos, { y: `${QUEUE}.Policer` }, {
      'y.CommittedRate': b, 'y.CommittedBurstSize': b, 'y.PeakRate': b, 'y.PeakBurstSize': b, 'y.PolicerEnable': '1',
    })
    return (await free()) ?? Promise.reject(new RouterError('rejected', 'The router did not save the speed limit.'))
  }

  #limitTo(policer: string, field: 'DestMACAddress' | 'SourceMACAddress', mac: string) {
    return this.write('add', PAGE.qos, { x: `${QUEUE}.Classification` }, {
      'x.X_HW_Dircetion': 'inbound', 'x.ClassInterface': 'ALLLAN', 'x.SourceMACAddress': '', 'x.DestMACAddress': '',
      'x.DestIP': '', 'x.DestMask': '', 'x.SourceIP': '', 'x.SourceMask': '', 'x.Protocol': '-1', 'x.DestPort': '-1',
      'x.DestPortRangeMax': '-1', 'x.SourcePort': '-1', 'x.SourcePortRangeMax': '-1', 'x.DSCPMark': '-1',
      'x.EthernetPriorityMark': '-1', 'x.X_HW_OutHardwareQueue': '0', 'x.ClassPolicer': policer, [`x.${field}`]: mac,
    })
  }

  // ---- maintenance

  async reboot() {
    await this.info() // proves the router is there, so a hang-up below means it is restarting
    await this.write('set', PAGE.manage, { x: 'InternetGatewayDevice.X_HW_DEBUG.SMP.DM.ResetBoard' }, {})
      .catch((e: RouterError) => { if (e.code !== 'unreachable') throw e })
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
