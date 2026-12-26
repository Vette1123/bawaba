import { createHash } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Family } from './registry.ts'
import type { Reply, RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Credentials, type Device, type Driver, type LineStats, type RouterInfo, type WanStatus,
  type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * Huawei HG630 V2 / DG8045 / HG633: JSON under /api/, every POST carries a single-use CSRF pair.
 * Request shapes come from the router's own scripts (landevices.js, wlan.js) and the MIT-licensed we-ip-changer.
 */
type Obj = Record<string, unknown>

const ADMIN = '/html/advance.html'
const RULES = '/api/ntwk/macfilter' // "Time Rules": the hours a device IS allowed online
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const RULE = 'bawaba-'
const CSRF_ERRORS = [1, 1001, 9007]
// BeaconType -> the field holding its cipher, as wlan.js maps them
const CIPHER: Record<string, string> = { None: '', WPA: 'WpaEncryptionMode', '11i': 'IEEEiEncryptionMode', WPAand11i: 'MixedEncryptionModes' }

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {})
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v : v ? [v] : []).map(obj)
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '')
const num = (v: unknown) => {
  const n = parseFloat(str(v))
  return Number.isFinite(n) ? n : undefined
}
const yes = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true'
const mac = (v: unknown) => (/^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i.test(str(v)) ? normMac(str(v)) : undefined)

/** Some firmwares guard replies as `while(1); /*{...}*\/`. */
function unwrap(text: string): unknown {
  const t = text.trim()
  try {
    return JSON.parse(t.startsWith('while(1);') ? t.slice(t.indexOf('/*') + 2, t.lastIndexOf('*/')) : t)
  } catch {
    throw new RouterError('unsupported', 'The router sent a reply Bawaba cannot read.')
  }
}

export class HuaweiHg implements Driver {
  readonly family = 'huawei-hg'
  http: RouterHttp
  #creds: Credentials | null = null
  #again = new SignInAgain()
  #csrf = { csrf_param: '', csrf_token: '' }

  constructor(http: RouterHttp) {
    this.http = http
  }

  // ---- session and CSRF

  async #loadCsrf(path: string) {
    const { text } = await this.http.request(path)
    const meta = (n: string) => text.match(new RegExp(`<meta\\s+name="${n}"\\s+content="([^"]+)"`))?.[1]
    const csrf_param = meta('csrf_param'), csrf_token = meta('csrf_token')
    if (!csrf_param || !csrf_token) throw new RouterError('unsupported', 'The router page has no security token.')
    this.#csrf = { csrf_param, csrf_token }
  }

  /** The only place tokens are spent and renewed. */
  async #exchange(path: string, body: Obj, headers?: Record<string, string>) {
    const r = await this.http.request(path, { json: { csrf: this.#csrf, ...body }, headers, timeoutMs: 35_000 })
    if (r.status >= 400 || r.status === 302) return { r, reply: {} as Obj }
    const reply = obj(unwrap(r.text))
    const csrf_param = str(reply.csrf_param), csrf_token = str(reply.csrf_token)
    if (csrf_param && csrf_token) this.#csrf = { csrf_param, csrf_token }
    return { r, reply }
  }

  async login(c: Credentials) {
    this.#creds = null
    this.http.cookies.clear()
    await this.#loadCsrf('/')
    let reply: Obj = {}
    for (let i = 0; i < 2; i++) { // the second round only follows a rejected token, never a refused password
      const { csrf_param, csrf_token } = this.#csrf
      const Password = sha256(c.username + Buffer.from(sha256(c.password)).toString('base64') + csrf_param + csrf_token)
      reply = (await this.#exchange('/api/system/user_login', { data: { UserName: c.username, Password } })).reply
      if (reply.errorCategory || !CSRF_ERRORS.includes(Number(reply.errcode))) break
      await this.#loadCsrf('/')
    }
    const result = str(reply.errorCategory)
    if (result !== 'ok') {
      const minutes = num(reply.waitTime)
      if (result.startsWith('Three_time_err')) {
        throw new RouterError('locked', 'Too many wrong passwords. The router is locked for now.', { seconds: (minutes ?? 1) * 60 })
      }
      if (result === 'Duplicate_login' || result === 'Too_Many_user') {
        throw new RouterError('session_busy', 'Someone else is signed in to the router. Try again in a few minutes.')
      }
      throw new RouterError('bad_credentials', 'Wrong username or password.')
    }
    this.#creds = c
    await this.#loadCsrf(ADMIN).catch(() => {}) // the token from the login reply still works without it
  }

  async logout() {
    if (!this.#creds) return
    this.#creds = null
    await this.#exchange('/api/system/user_logout', {})
    this.http.cookies.clear()
  }

  /** This firmware answers 404 to API calls without a session, so a 404 is checked against a page that always exists. */
  async #session(path: string, send: () => Promise<Reply>): Promise<Reply> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    const gone = (r: Reply) => [302, 401, 403, 404].includes(r.status)
    let r = await send()
    if (gone(r) && gone(await this.http.request('/api/system/HostInfo'))) {
      await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
      r = await send()
    }
    if (r.status >= 300) throw new RouterError('unsupported', `The router has no ${path} page.`, { status: r.status })
    return r
  }

  async #get(path: string) {
    return unwrap((await this.#session(path, () => this.http.request(path))).text)
  }

  async #post(path: string, body: Obj, headers?: Record<string, string>) {
    let reply: Obj = {}
    const send = async () => {
      const x = await this.#exchange(path, body, headers)
      reply = x.reply
      return x.r
    }
    await this.#session(path, send)
    if (CSRF_ERRORS.includes(Number(reply.errcode))) { // nothing was done
      await this.#loadCsrf(ADMIN)
      await this.#session(path, send)
    }
    const code = Number(reply.errcode ?? 0)
    if (code !== 0) throw new RouterError('rejected', 'The router rejected the change.', { code })
  }

  // ---- reads

  async info(): Promise<RouterInfo> {
    const d = list(await this.#get('/api/system/deviceinfo'))[0] ?? {}
    const extra = (p: string) => this.#get(p).then(list).catch((e: RouterError) => {
      if (e.code === 'unsupported') return []
      throw e
    })
    const m = (await extra('/api/system/process'))[0] ?? {}
    const temps = await extra('/api/system/temperature')
    const total = num(m.Memtotal), used = num(m.Memused)
    return {
      vendor: 'Huawei', model: str(d.DeviceName) || 'Huawei gateway', serial: str(d.SerialNumber),
      firmware: str(d.SoftwareVersion), hardware: str(d.HardwareVersion), uptimeSec: num(d.UpTime),
      memPct: total && used !== undefined ? Math.round((used / total) * 100) : undefined,
      temperatureC: num((temps.find((t) => t.TempName === 'CPU') ?? temps[0])?.Temperature),
    }
  }

  async #rules() {
    return list(await this.#get(RULES)).filter((r) => str(r.ID)).map((r) => ({
      id: str(r.ID), name: str(r.RuleName), enabled: yes(r.Enable), macs: list(r.Devices).map((d) => mac(d.MACAddress)),
    }))
  }

  async devices(): Promise<Device[]> {
    const hosts = list(await this.#get('/api/system/HostInfo'))
    const blocked = new Set((await this.#rules()).filter((r) => r.enabled && r.name.startsWith(RULE)).flatMap((r) => r.macs))
    const out = new Map<string, Device>()
    for (const h of hosts) {
      const id = mac(h.MACAddress)
      if (!id || out.get(id)?.online) continue
      const port = str(h.Layer2Interface)
      const ssid = port.match(/^SSID(\d+)/)?.[1]
      const online = yes(h.Active46 ?? h.Active)
      out.set(id, {
        mac: id, ip: str(h.IPAddress), hostname: str(h.ActualName) || str(h.HostName), online, blocked: blocked.has(id),
        band: port.startsWith('LAN') ? 'lan' : ssid ? (Number(ssid) >= 5 ? '5' : '2.4') : 'unknown',
        ...(online ? { rssiDbm: num(h.Rssi) || undefined } : {}),
      })
    }
    return [...out.values()]
  }

  async line(): Promise<LineStats> {
    const d = list(await this.#get('/api/ntwk/dslinfo'))[0] ?? {}
    return {
      kind: 'dsl', up: str(d.Status) === 'Up', mode: str(d.Modulation) || undefined,
      downKbps: num(d.DownCurrRate), upKbps: num(d.UpCurrRate),
      maxDownKbps: num(d.DownstreamMaxBitRate), maxUpKbps: num(d.UpstreamMaxBitRate),
      snrDownDb: num(d.DownMargin), snrUpDb: num(d.UpMargin),
      attenuationDownDb: num(d.DownAttenuation), attenuationUpDb: num(d.UpAttenuation),
    }
  }

  async #internet() {
    const all = list(await this.#get('/api/ntwk/wan')).filter((w) => str(w.ID))
    const score = (w: Obj) => (w.ConnectionStatus === 'Connected' ? 4 : 0) + (str(w.ServiceList).includes('INTERNET') ? 2 : 0) + (yes(w.IsDefault) ? 1 : 0)
    return all.sort((a, b) => score(b) - score(a))[0]
  }

  async wan(): Promise<WanStatus> {
    const w = (await this.#internet()) ?? {}
    return {
      connected: w.ConnectionStatus === 'Connected', type: str(w.ConnectionType) || undefined,
      ip: str(w.IPv4Addr) || undefined, gateway: str(w.IPv4Gateway) || undefined,
      dns: str(w.IPv4DnsServers).split(',').filter(Boolean), username: str(w.Username) || undefined,
    }
  }

  async reconnect() {
    const w = await this.#internet()
    if (!w || !str(w.ConnectionType).startsWith('PPP')) throw new RouterError('unsupported', 'There is no PPPoE connection to restart.')
    await this.#post('/api/ntwk/wan', { action: 'pppreset', data: { ID: w.ID } })
  }

  // ---- Wi-Fi

  async #wlan() {
    return list(await this.#get('/api/ntwk/WlanBasic')).filter((w) => str(w.ID))
  }

  async wifi(): Promise<WifiNetwork[]> {
    return (await this.#wlan()).map((w) => {
      const main = w.FrequencyBand !== '5GHz'
      const key = str(w.WpaPreSharedKey)
      return {
        id: str(w.ID), band: main ? '2.4' : '5', ssid: str(w.WifiSsid), enabled: yes(w.WifiEnable) && yes(w.WifiSsidEnable),
        hidden: yes(w.WifiHideBroadcast), password: /^\*+$/.test(key) ? undefined : key,
        security: str(w.BeaconType), securityOptions: ['None', '11i', 'WPAand11i'],
        channel: num(w.Channel), width: str(w.X_Wlan11NBWControl) || undefined, powerPct: num(w.TransmitPower),
        ...(main ? { channelOptions: Array.from({ length: 14 }, (_, i) => i), widthOptions: ['20', '20_40', '40'] } : {}),
      }
    })
  }

  async setWifi(id: string, patch: WifiPatch) {
    const all = await this.#wlan()
    const w = all.find((x) => str(x.ID) === id)
    if (!w) throw new RouterError('invalid', 'No such Wi-Fi network.')
    const { ssid, enabled, hidden, password, security, channel, width, powerPct, maxClients, wps } = patch
    const radio = [channel, width, powerPct].some((v) => v !== undefined)
    if (maxClients !== undefined || wps !== undefined || (radio && w.FrequencyBand === '5GHz')) {
      throw new RouterError('unsupported', 'Bawaba cannot change that Wi-Fi setting on this router.')
    }
    if (ssid !== undefined && (!ssid || ssid.length > 32)) throw new RouterError('invalid', 'The network name needs 1 to 32 characters.')
    if (password !== undefined && (password.length < 8 || password.length > 63)) throw new RouterError('invalid', 'The password needs 8 to 63 characters.')
    if (security !== undefined && !(security in CIPHER)) throw new RouterError('invalid', 'Unknown security mode.')

    if ([ssid, hidden, password, security].some((v) => v !== undefined) || (enabled && !yes(w.WifiSsidEnable))) {
      // The router saves every SSID at once; a masked password sent back means "keep".
      const data = all.map((x) => {
        const mine = x === w
        const beacontype = (mine ? security : undefined) ?? str(x.BeaconType)
        if (!(beacontype in CIPHER)) throw new RouterError('unsupported', `A network uses ${beacontype}, which Bawaba would not save correctly.`)
        const open = beacontype === 'None'
        return {
          ID: x.ID, ssid: (mine ? ssid : undefined) ?? x.WifiSsid, ssidenable: mine && enabled ? true : x.WifiSsidEnable,
          isolate: x.X_WlanIsolateControl, advertisement: ((mine ? hidden : undefined) ?? yes(x.WifiHideBroadcast)) ? 0 : 1,
          beacontype: open ? 'Basic' : beacontype, ...(open ? { basicencmode: 'None' } : { wpaencmode: x[CIPHER[beacontype]!] }),
          wpakey: (mine ? password : undefined) ?? x.WpaPreSharedKey,
        }
      })
      await this.#post('/api/ntwk/WlanBasic', { action: 'AllSsidSettings', data })
    }
    if (radio) {
      const config2g = {
        ID: w.ID, country: w.RegulatoryDomain === 'Other' ? 'GB' : w.RegulatoryDomain, power: powerPct ?? w.TransmitPower,
        mode: w.WlanStandard, channel: channel ?? w.Channel, wmm: w.WMMEnable,
        ...(['b/g/n', 'g/n', 'n'].includes(str(w.WlanStandard))
          ? { nmcs: w.X_Wlan11NHtMcs, nbw: width ?? w.X_Wlan11NBWControl, ngi: w.X_Wlan11NGIControl }
          : { rate: w.MaxBitRate }),
      }
      await this.#post('/api/ntwk/WlanBasic', { action: 'SendSettings', data: { config2g } })
    }
    if (enabled !== undefined && (!enabled || !yes(w.WifiEnable))) {
      await this.#post('/api/ntwk/wlanradio', { data: { [w.FrequencyBand === '5GHz' ? 'Enable5G' : 'Enable2G']: enabled } })
    }

    const now = (await this.wifi()).find((x) => x.id === id)
    const wanted = { ssid, enabled, hidden, security, channel, width, powerPct }
    if (!now || Object.entries(wanted).some(([k, v]) => v !== undefined && now[k as keyof typeof wanted] !== v)) {
      throw new RouterError('rejected', 'The router accepted the Wi-Fi change but did not save it.')
    }
  }

  // ---- blocking

  async setBlocked(rawMac: string, blocked: boolean) {
    const id = normMac(rawMac)
    const mine = (await this.#rules()).filter((r) => r.name.startsWith(RULE) && r.macs.includes(id))
    if (blocked) {
      if (mine.some((r) => r.enabled)) return
      // A rule lists allowed hours and needs some on each day, so "never" is one minute at 4 am.
      const data: Obj = {
        ID: mine[0]?.id ?? '', RuleName: RULE + id.replaceAll(':', ''), Enable: 1, TimeMode: '1',
        DailyFrom: '04:00', DailyTo: '04:01', Devices: [{ MACAddress: id }],
      }
      for (const d of DAYS) Object.assign(data, { [`${d}From`]: '04:00', [`${d}To`]: '04:01', [`${d}enable`]: true })
      await this.#post(RULES, { action: mine.length ? 'update' : 'create', data }).catch((e: RouterError) => {
        if (e.detail.code === 9004) throw new RouterError('limit_reached', 'The router has no room for another rule. Unblock a device first.')
        throw e
      })
    } else {
      for (const r of mine) await this.#post(RULES, { action: 'delete', data: { ID: r.id } })
    }
    const stuck = (await this.#rules()).some((r) => r.enabled && r.name.startsWith(RULE) && r.macs.includes(id))
    if (stuck !== blocked) throw new RouterError('rejected', 'The router accepted the change but did not save it.')
  }

  // ---- maintenance

  async changePassword(oldPw: string, newPw: string) {
    const users = list(await this.#get('/api/system/useraccount'))
    const me = users.find((u) => u.username === this.#creds?.username)
    if (!me) throw new RouterError('unsupported', 'The router does not list this account.')
    await this.#post('/api/system/useraccount', {
      action: 'set', data: { ID: me.ID, Username: me.username, Password: newPw, OldPassword: oldPw },
    })
    this.#creds = { username: str(me.username), password: newPw }
  }

  async reboot() {
    await this.#loadCsrf(ADMIN)
    // The firmware wants a form content type around a JSON body here.
    await this.#post('/api/service/reboot.cgi', {}, { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' })
      .catch((e: RouterError) => { if (e.code !== 'unreachable') throw e }) // it may hang up while restarting
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: ADMIN }
  }
}

export const huaweiHg: Family = {
  id: 'huawei-hg',
  models: ['HG630 V2', 'DG8045', 'HG633'],
  detect: ({ text }) => (/name="csrf_param"/.test(text) && /name="csrf_token"/.test(text)
    ? text.match(/\b(HG630 ?V2|DG8045|HG633)\b/)?.[1] ?? 'Huawei HG gateway'
    : null),
  create: (http) => new HuaweiHg(http),
}
