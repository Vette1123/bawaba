import { constants, createHash, publicEncrypt } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Reply, RouterHttp } from './http.ts'
import type { Family } from './registry.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type LineStats,
  type PortForward, type RouterInfo, type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * ZTE ZXHN home gateways. Two web interfaces exist, told apart at sign-in:
 * "lp" (WE firmware): /getpage.lua page first, then /common_page/*_lua.lua; `Check` is a plain SHA-256.
 * "tag" (newer): /?_type=menuView then menuData; `Check` is that SHA-256 RSA-encrypted.
 */
const RSA_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAodPTerkUVCYmv28SOfRV
7UKHVujx/HjCUTAWy9l0L5H0JV0LfDudTdMNPEKloZsNam3YrtEnq6jqMLJV4ASb
1d6axmIgJ636wyTUS99gj4BKs6bQSTUSE8h/QkUYv4gEIt3saMS0pZpd90y6+B/9
hZxZE/RKU8e+zgRqp1/762TB7vcjtjOwXRDEL0w71Jk9i8VUQ59MR1Uj5E8X3WIc
fYSK5RWBkMhfaTRM6ozS9Bqhi40xlSOb3GBxCmliCifOJNLoO9kFoWgAIw5hkSIb
GH+4Csop9Uy8VvmmB+B3ubFLN35qIa5OG5+SDXn4L7FeAA5lRiGxRi8tsWrtew8w
nwIDAQAB
-----END PUBLIC KEY-----`

// Capabilities with no evidence on the "tag" interface.
const LP_ONLY = ['setWifi', 'setBlocked', 'forwards', 'addForward', 'removeForward', 'changePassword'] as const
// The only fields the reference sends when applying DHCP on the "tag" interface; the fallbacks are its values for unused ones.
const TAG_DHCP: [string, string?][] = [
  ['_InstID', 'IGD'], ['IPAddr'], ['SubMask'], ['_InstID_BRGRP2ndIP', ''], ['SecIPAddr', '0.0.0.0'], ['SecNetMask', '0.0.0.0'],
  ['SubnetMask'], ['MinAddress'], ['MaxAddress'], ['IPRouters'], ['ServerEnable'], ['SecEnable', '0'],
  ['DnsServerSource'], ['DNSServer1', ''], ['DNSServer2', ''], ['LeaseTime'],
]

const DHCP = ['Localnet_LanMgrIpv4', 'Localnet_LanMgrIpv4_DHCPBasicCfg'] as const
const PARENT = ['Internet_Parent_Ctrl', 'ParentCtrl'] as const
const FORWARD = ['Internet_PortForwarding', 'PortForwarding'] as const
const RADIO = ['Localnet_WlanBasicAd', 'Localnet_WlanBasicAd_WlanBasicAdConf'] as const
const SSID = ['Localnet_WlanBasicAd', 'Localnet_WlanBasicAd_WLANSSIDConf_EncryOption'] as const
const WAN_LP = 'Internet_Internet_lua.lua?TypeUplink=1&pageType=1'

type Row = Record<string, string>
type Objs = Record<string, Row[]>

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const num = (s: string | undefined) => (s && Number.isFinite(Number(s)) ? Number(s) : undefined)
const ip = (s: string | undefined) => (s && s !== '0.0.0.0' ? s : undefined)
const safeName = (s: string, mac: string) => s.replace(/[^\w-]/g, '').slice(0, 28) || `dev_${mac.replace(/:/g, '').slice(-6)}`
const unescapeJs = (s: string) => s.replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
const decode = (s: string) => s
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
// The page reassigns the token several times; the last assignment is the one its own scripts use.
const pageToken = (html: string) => {
  const last = [...html.matchAll(/_sessionTmpToken\s*=\s*["']([^"']*)["']/g)].at(-1)?.[1]
  return last === undefined ? undefined : unescapeJs(last)
}
// The router has one seat. Whoever comes second gets a page about that instead of the main one, also with the right password.
const TAKEN = /preempt_sessid|is configuring the device/i
const signInForm = (html: string) => html.includes('Frm_Username')
const readable = (s: string | undefined) => (s && !/^[*\s]+$/.test(s) ? s : undefined)

function parseXml(text: string): { error: string; objs: Objs } {
  const objs: Objs = {}
  for (const [, id, body] of text.matchAll(/<(OBJ_\w+|ID_\w+)>([\s\S]*?)<\/\1>/g)) {
    for (const [, inst] of body!.matchAll(/<Instance>([\s\S]*?)<\/Instance>/g)) {
      const pairs = [...inst!.matchAll(/<ParaName>([^<]*)<\/ParaName>\s*<ParaValue(?:\/>|>([^<]*)<\/ParaValue>)/g)]
      ;(objs[id!] ??= []).push(Object.fromEntries(pairs.map((m) => [m[1]!, decode(m[2] ?? '')])))
    }
  }
  return { error: text.match(/<IF_ERRORSTR>([^<]*)</)?.[1]?.trim() ?? '', objs }
}

const rows = (o: Objs, id?: string): Row[] => (id ? o[id] : Object.values(o)[0]) ?? []
const isAlwaysBlock = (r: Row) => r.FilterMode === 'NotAllowed' && r.Week === '127' &&
  Number(r.StartHour) === 0 && Number(r.StartMin) === 0 && Number(r.EndHour) === 23 && Number(r.EndMin) === 59

export class Zte implements Driver {
  readonly family = 'zte'
  http: RouterHttp
  #creds: Credentials | null = null
  #tag = false
  #loginToken = ''
  #again = new SignInAgain()

  constructor(http: RouterHttp) {
    this.http = http
  }

  // ---- session

  /** Only on the "lp" interface. The other one also needs a token that comes with the sign-in. */
  session() {
    return this.#creds && !this.#tag ? JSON.stringify([...this.http.cookies]) : undefined
  }

  /** The devices page opens only in a session, so this is still ours when it does. */
  async #back(session: string) {
    this.#tag = false
    this.http.cookies = new Map(JSON.parse(session))
    return !this.#shut(await this.#get(this.#path('Localnet_LocalnetStatusAd')))
  }

  async login({ session, ...c }: Credentials) {
    this.#creds = null
    if (c.known && session && await this.#back(session)) return void (this.#creds = c)
    this.http.cookies.clear()
    this.http.cookies.set('_TESTCOOKIESUPPORT', '1')
    const landing = (await this.http.request('/')).text
    const entry = this.#json((await this.#get('/?_type=loginData&_tag=login_entry')).text)
    this.#tag = typeof entry?.sess_token === 'string' || entry?.lockingTime !== undefined
    if (this.#tag) await this.#loginTag(c, entry!)
    else await this.#loginLp(c, landing)
    if (TAKEN.test((await this.http.request('/')).text)) throw this.#busy()
    // A new password to choose, a wizard: the router takes the password and still opens nothing until that is done.
    if (!this.#tag && await this.#sentAway('Localnet_LocalnetStatusAd') && await this.#sentAway('ManagDiag_StatusManag')) {
      throw new RouterError('rejected', 'The router wants something done on its own page first.', { why: 'own_page' })
    }
    this.#creds = c
    if (this.#tag) Object.assign(this, Object.fromEntries(LP_ONLY.map((m) => [m, undefined])))
  }

  #json(text: string): Record<string, unknown> | undefined {
    try {
      const v: unknown = JSON.parse(text)
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
    } catch {
      return undefined
    }
  }

  #get(path: string) {
    return this.http.request(path, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
  }

  #locked(seconds: number) {
    return new RouterError('locked', 'Too many wrong passwords. The router is locked for now.', { seconds })
  }

  #busy() {
    return new RouterError('session_busy', 'Another admin is signed in to the router.')
  }

  #refused(message: string) {
    if (/another user|already logged|other user|preempt/i.test(message)) return this.#busy()
    // The router says why when it judged the password. Without a word it did not, so the saved one is not given up.
    return new RouterError('bad_credentials', 'Wrong username or password.', message ? {} : { counted: false })
  }

  async #nonce(path: string) {
    const nonce = (await this.#get(path)).text.replace(/<[^>]*>/g, '').trim()
    if (!/^\w+$/.test(nonce)) throw new RouterError('unsupported', 'The router did not issue a sign-in challenge.')
    return nonce
  }

  async #loginTag(c: Credentials, entry: Record<string, unknown>) {
    if (Number(entry.lockingTime) > 0) throw this.#locked(Number(entry.lockingTime))
    const salt = await this.#nonce('/?_type=loginData&_tag=login_token')
    const r = await this.http.request('/?_type=loginData&_tag=login_entry', {
      form: { action: 'login', Username: c.username, Password: sha256(c.password + salt), _sessionTOKEN: String(entry.sess_token) },
      headers: { 'X-Requested-With': 'XMLHttpRequest', Origin: this.http.origin },
    })
    const res = this.#json(r.text)
    if (Number(res?.lockingTime) > 0) throw this.#locked(Number(res!.lockingTime))
    if (!res || (!res.login_need_refresh && res.loginErrType !== '') || res.loginErrMsg) throw this.#refused(String(res?.loginErrMsg ?? ''))
    this.#loginToken = String(res.sess_token ?? entry.sess_token)
  }

  async #loginLp(c: Credentials, landing: string) {
    if (TAKEN.test(landing)) throw this.#busy()
    if (!signInForm(landing)) throw new RouterError('unsupported', 'Unknown ZTE sign-in page.')
    const lockSec = (html: string) => Number(html.match(/DiaplayLockTime\s*=\s*"?(\d+)/)?.[1] ?? 0)
    if (lockSec(landing) > 0) throw this.#locked(lockSec(landing))
    // Only when the form itself sends one. Older models take a sign-in with a token they did not ask for and open nothing.
    const token = landing.match(/addParameter\("_sessionTOKEN",\s*"([^"]+)"\)/)?.[1]
    const nonce = await this.#nonce('/function_module/login_module/login_page/logintoken_lua.lua')
    const posted = await this.http.request('/', {
      form: { Username: c.username, Password: sha256(c.password + nonce), action: 'login', ...(token ? { _sessionTOKEN: token } : {}) },
      headers: { Origin: this.http.origin },
    })
    const after = (await this.http.request('/')).text
    const both = posted.text + after
    if (TAKEN.test(both)) throw this.#busy()
    if (signInForm(after)) {
      if (lockSec(both) > 0) throw this.#locked(lockSec(both))
      throw this.#refused(both.match(/login_err_msg\s*=\s*"([^"]+)"/)?.[1] ?? '')
    }
  }

  async logout() {
    if (!this.#creds) return
    this.#creds = null
    if (this.#tag) {
      await this.http.request('/?_type=loginData&_tag=logout_entry', { form: { IF_LogOff: '1' } })
    } else {
      const main = (await this.http.request('/')).text
      const token = signInForm(main) ? undefined : pageToken(main)
      if (token) await this.http.request('/', { form: `IF_LogOff=1&sess_token=${encodeURIComponent(token)}` })
    }
    this.http.cookies.clear()
  }

  // ---- transport

  #path(page: string) {
    return this.#tag ? `/?_type=menuView&_tag=${page}&Menu3Location=0` : `/getpage.lua?pid=123&nextpage=${page}_t.lp&Menu3Location=0`
  }

  /**
   * The router did not open this page. The word SessionTimeout alone means nothing: its pages carry a script that names it.
   * Without a session it sends the sign-in form, that word as its error, or a page of one line that leads to "/".
   */
  #shut(r: Reply) {
    return r.status >= 400 || signInForm(r.text) || /<IF_ERRORSTR>\s*SessionTimeout/.test(r.text)
      || /^\s*<script[^>]*>\s*[\w.]*location(\.href)?\s*=\s*["']\/["'];?\s*<\/script>\s*$/.test(r.text)
  }

  async #sentAway(page: string) {
    const r = await this.#get(this.#path(page))
    return r.status < 400 && this.#shut(r)
  }

  /** The main page opens only in a session. A page the model lacks is answered just like an ended one. */
  async #alive() {
    const main = (await this.http.request('/')).text
    return !signInForm(main) && !TAKEN.test(main)
  }

  async #resume() {
    if (!(await this.#alive())) await this.#again.run(this.#creds!, (c) => this.login(c), (c) => { this.#creds = c })
  }

  /** Opens a page, which both enables its data endpoints and yields the write token. Signs in again if the session ended. */
  async #open(page: string): Promise<string> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    let r = await this.#get(this.#path(page))
    if (this.#shut(r)) {
      await this.#resume()
      r = await this.#get(this.#path(page))
      if (this.#shut(r)) throw new RouterError('unsupported', `The router has no ${page} page.`, { status: r.status })
    }
    return r.text
  }

  #url(data: string) {
    return this.#tag ? `/?_type=menuData&_tag=${data}` : `/common_page/${data.includes('.lua') ? data : `${data}_lua.lua`}`
  }

  async #read(page: string, data: string): Promise<Objs> {
    for (let again = false; ; again = true) {
      await this.#open(page)
      const r = await this.#get(this.#url(data))
      const x = parseXml(r.text)
      if (x.error === 'SUCC' || (!x.error && Object.keys(x.objs).length)) return x.objs
      if (x.error !== 'SessionTimeout' || again) {
        throw new RouterError('unsupported', `The router did not return ${data.split('?')[0]}.`, { error: x.error, status: r.status })
      }
      await this.#resume()
    }
  }

  async #post(page: string, data: string, action: string, fields: [string, string][]) {
    const token = pageToken(await this.#open(page)) ?? (this.#tag ? this.#loginToken : undefined)
    if (!token) throw new RouterError('rejected', 'The router did not issue a write token.')
    const body = [['IF_ACTION', action], ...fields, ['_sessionTOKEN', token]].map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&')
    const hash = sha256(body)
    const r = await this.http.request(this.#url(data), {
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: this.http.origin,
        Check: this.#tag ? publicEncrypt({ key: RSA_KEY, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(hash)).toString('base64') : hash,
      },
      timeoutMs: 35_000,
    })
    const x = parseXml(r.text)
    if (x.error !== 'SUCC') throw new RouterError('rejected', 'The router rejected the change.', { status: r.status, error: x.error })
  }

  #verify(ok: boolean) {
    if (!ok) throw new RouterError('rejected', 'The router accepted the change but did not keep it.')
  }

  // ---- reads

  async info(): Promise<RouterInfo> {
    const o = this.#tag
      ? await this.#read('statusMgr', 'devmgr_statusmgr_lua.lua')
      : await this.#read('ManagDiag_StatusManag', 'ManagReg')
    const d = (this.#tag ? rows(o, 'OBJ_DEVINFO_ID') : rows(o))[0] ?? {}
    const cpu = rows(o, 'OBJ_CPUMEMUSAGE_ID')[0] ?? {}
    const cores = Object.keys(cpu).filter((k) => /^CpuUsage\d/.test(k)).map((k) => num(cpu[k])).filter((n) => n !== undefined)
    return {
      vendor: 'ZTE', model: d.ModelName || 'ZXHN', firmware: d.SoftwareVer, hardware: d.HardwareVer, serial: d.SerialNumber,
      uptimeSec: num(rows(o, 'OBJ_POWERONTIME_ID')[0]?.PowerOnTime),
      cpuPct: cores.length ? Math.round(cores.reduce((a, b) => a + b, 0) / cores.length) : undefined,
      memPct: num(cpu.MemUsage),
    }
  }

  async devices(): Promise<Device[]> {
    const seen: Row[] = []
    let rules: Row[] = []
    if (this.#tag) {
      seen.push(...rows(await this.#read('homePage', 'wlan_homepage_lua.lua&InstNum=50'), 'OBJ_ACCESSDEV_ID'))
    } else {
      const page = 'Localnet_LocalnetStatusAd'
      seen.push(...rows(await this.#read(page, 'Localnet_WLAN_AccessDev')), ...rows(await this.#read(page, 'home_lanDevice')))
      rules = rows(await this.#read(...PARENT)).filter((r) => isAlwaysBlock(r) && r.Enable !== '0')
    }
    const found = new Map<string, Device>()
    const add = (raw: string | undefined, d: Partial<Device>) => {
      if (!/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(raw ?? '')) return
      const mac = normMac(raw!)
      if (!found.has(mac)) found.set(mac, { mac, ip: '', hostname: '', band: 'unknown', online: false, blocked: false, ...d })
      return found.get(mac)
    }
    for (const r of seen) {
      const port = r.AliasName ?? ''
      const ssid = Number(port.match(/^SSID(\d+)/i)?.[1] ?? 0)
      const band: Band = ssid ? (ssid >= 5 ? '5' : '2.4') : /^LAN/i.test(port) ? 'lan' : 'unknown'
      add(r.MACAddress, { ip: r.IPAddress ?? '', hostname: r.HostName ?? '', band, online: true })
    }
    for (const r of rules) {
      const d = add(r.ChildId, { hostname: r.Name ?? '' })
      if (d) d.blocked = true
    }
    return [...found.values()]
  }

  async line(): Promise<LineStats> {
    const o = this.#tag
      ? await this.#read('dslWanStatus', 'dsl_interface_status_lua.lua')
      : await this.#read('Internet_AdminInternetStatus_DSL', 'internet_dsl_interface')
    const l = (this.#tag ? rows(o, 'OBJ_DSLINTERFACE_ID') : rows(o))[0]
    if (!l) throw new RouterError('unsupported', 'The router reports no DSL line.')
    // The newer interface reports margins and attenuation in tenths of a dB.
    const db = (s: string | undefined) => (num(s) === undefined ? undefined : num(s)! / (this.#tag ? 10 : 1))
    return {
      kind: 'dsl', up: /^up$|showtime/i.test(l.Status ?? '') || (!l.Status && Number(l.Downstream_current_rate) > 0),
      mode: l.Module_type || undefined,
      downKbps: num(l.Downstream_current_rate), upKbps: num(l.Upstream_current_rate),
      maxDownKbps: num(l.Downstream_max_rate), maxUpKbps: num(l.Upstream_max_rate),
      snrDownDb: db(l.Downstream_noise_margin), snrUpDb: db(l.Upstream_noise_margin),
      attenuationDownDb: db(l.Downstream_attenuation), attenuationUpDb: db(l.Upstream_attenuation),
      crcDown: num(l.DownCrc_errors), crcUp: num(l.UpCrc_errors),
    }
  }

  async wan(): Promise<WanStatus> {
    const o = this.#tag
      ? await this.#read('ethWanStatus', 'wan_internetstatus_lua.lua&TypeUplink=2&pageType=1')
      : await this.#read('Internet_AdminInternetStatus_DSL', WAN_LP)
    const all = rows(o, 'ID_WAN_COMFIG')
    const up = all.filter((w) => w.ConnStatus === 'Connected')
    const w = up.find((x) => ip(x.IPAddress)) ?? up[0] ?? all[0]
    if (!w) throw new RouterError('unsupported', 'The router reports no internet connection entry.')
    return {
      connected: w.ConnStatus === 'Connected', type: w.wantype?.toUpperCase() || undefined, ip: ip(w.IPAddress), gateway: ip(w.GateWay),
      dns: [w.DNS1, w.DNS2].map(ip).filter((s) => s !== undefined), username: w.UserName || undefined, uptimeSec: num(w.UpTime),
    }
  }

  // ---- Wi-Fi

  async wifi(): Promise<WifiNetwork[]> {
    if (this.#tag) {
      return rows(await this.#read('wlanBasic', 'wlan_sssidconf_lua.lua'), 'OBJ_WLANAP_ID').map((a) => ({
        id: a._InstID!, band: Number(a._InstID!.match(/AP(\d+)/)?.[1] ?? 1) <= 4 ? '2.4' : '5',
        ssid: a.ESSID ?? '', enabled: a.Enable === '1', security: a.BeaconType,
      }))
    }
    const [aps, conf] = [await this.#read(...SSID), await this.#read(...RADIO)]
    return rows(aps, 'OBJ_WLANAP_ID').map((a) => {
      const radio = a.WLANViewName
      const c = rows(conf, 'OBJ_WLANSETTING_ID').find((x) => x._InstID === radio) ?? {}
      const chans = rows(conf, 'OBJ_CHANNEL_ID').filter((x) => x.Band === c.Band)
      const list = chans.find((x) => x.BandWidth === c.BandWidth)?.ChannelList
      const first = rows(aps, 'OBJ_WLANAP_ID').find((x) => x.WLANViewName === radio)
      return {
        id: a._InstID!, band: c.Band?.startsWith('5') ? '5' : '2.4', ssid: a.ESSID ?? '', enabled: a.Enable === '1',
        hidden: a.ESSIDHideEnable === '1', guest: first !== a, security: a.BeaconType, maxClients: num(a.MaxUserNum),
        password: readable(this.#psk(aps, a._InstID!)?.KeyPassphrase),
        channel: c.AutoChannelEnabled === '1' ? 0 : num(c.Channel),
        channelOptions: list ? [0, ...list.split(',').filter(Boolean).map(Number)] : undefined,
        width: c.BandWidth, widthOptions: chans.length ? [...new Set(chans.map((x) => x.BandWidth!))] : undefined,
        powerPct: num(c.TxPower?.replace('%', '')),
      }
    })
  }

  #psk(o: Objs, ap: string) {
    return rows(o, 'OBJ_WLANPSK_ID').find((p) => p._InstID?.startsWith(`${ap}.`))
  }

  async setWifi?(id: string, patch: WifiPatch) {
    if (patch.security !== undefined || patch.wps !== undefined) throw new RouterError('invalid', 'Security mode and WPS cannot be changed here.')
    const o = await this.#read(...SSID)
    const ap = rows(o, 'OBJ_WLANAP_ID').find((a) => a._InstID === id)
    if (!ap) throw new RouterError('invalid', 'No such Wi-Fi network.')
    const flag = (v: boolean | undefined, cur: string) => (v === undefined ? cur : v ? '1' : '0')

    if ([patch.ssid, patch.enabled, patch.hidden, patch.password, patch.maxClients].some((v) => v !== undefined)) {
      const open = ap.BeaconType === 'None'
      const psk = this.#psk(o, id)
      const key = patch.password ?? readable(psk?.KeyPassphrase)
      // The form posts the whole network, so an unreadable password would be overwritten with nothing.
      if (!open && key === undefined) throw new RouterError('invalid', 'The router hides the current Wi-Fi password. Enter it to save changes.')
      if (patch.password !== undefined && (open || !/^[\x20-\x7e]{8,63}$/.test(patch.password))) {
        throw new RouterError('invalid', open ? 'This network has no password.' : 'The Wi-Fi password needs 8 to 63 Latin characters.')
      }
      const want = {
        Enable: flag(patch.enabled, ap.Enable!), ESSID: patch.ssid ?? ap.ESSID!,
        ESSIDHideEnable: flag(patch.hidden, ap.ESSIDHideEnable!), MaxUserNum: String(patch.maxClients ?? ap.MaxUserNum),
      }
      const keep = (k: string): [string, string] => [k, ap[k] ?? '']
      await this.#post(...SSID, 'Apply', [
        ['Enable', want.Enable], ['_InstID', id], ['_PSKCONIG', open ? 'N' : 'Y'], ['_EAPCONIG', 'N'],
        ...['BeaconType', 'WPAAuthMode', '11iAuthMode', 'WPAEncryptType', '11iEncryptType', 'MasterAuthServerIp'].map(keep),
        ['_InstID_PSK', psk?._InstID ?? `${id}.PSK1`], ['ESSID', want.ESSID], ['ESSIDHideEnable', want.ESSIDHideEnable],
        ['KeyPassphrase', key ?? ''], ['Switch_KeyPassType', '0'], keep('MasterAuthServerPort'), keep('MasterAuthServerSecret'),
        ['Switch_ServerSecret', '0'], ['MaxUserNum', want.MaxUserNum],
      ])
      const after = await this.#read(...SSID)
      const now = rows(after, 'OBJ_WLANAP_ID').find((a) => a._InstID === id)
      const pass = readable(this.#psk(after, id)?.KeyPassphrase)
      this.#verify(Object.entries(want).every(([k, v]) => now?.[k] === v) && (pass === undefined || patch.password === undefined || pass === patch.password))
    }

    if (patch.channel !== undefined || patch.width !== undefined || patch.powerPct !== undefined) {
      const radio = async () => rows(await this.#read(...RADIO), 'OBJ_WLANSETTING_ID').find((r) => r._InstID === ap.WLANViewName)
      const c = await radio()
      if (!c) throw new RouterError('unsupported', 'The router has no radio settings for this network.')
      const want: Row = {}
      if (patch.channel !== undefined) {
        want.AutoChannelEnabled = patch.channel === 0 ? '1' : '0'
        if (patch.channel !== 0) want.Channel = String(patch.channel)
      }
      if (patch.width !== undefined) want.BandWidth = patch.width
      if (patch.powerPct !== undefined) {
        if (![20, 40, 60, 80, 100].includes(patch.powerPct)) throw new RouterError('invalid', 'Power must be 20, 40, 60, 80 or 100%.')
        want.TxPower = `${patch.powerPct}%`
      }
      const v: Row = { ...c, ...want }
      const keys = ['_InstID', 'BasicDataRates', 'OpDataRates', '11nMode', 'GreenField', 'AutoChannelEnabled', 'Band', 'Channel',
        'SideBand', 'Standard', 'BandWidth', 'CardMode', 'PowerEnhance', 'BeaconInterval', 'TxPower']
      await this.#post(...RADIO, 'Apply', keys.filter((k) => k in v).map((k) => [k, v[k]!]))
      const now = await radio()
      this.#verify(Object.entries(want).every(([k, val]) => now?.[k] === val))
    }
  }

  // ---- LAN / DHCP

  async #dhcp(): Promise<Row> {
    const o = this.#tag ? await this.#read('lanMgrIpv4', 'dhcp4s_dhcpbasiccfg_lua.lua') : await this.#read(...DHCP)
    const cfg = rows(o, 'OBJ_Br0AndDhcpsHosCfg_ID')[0]
    if (!cfg) throw new RouterError('unsupported', 'The router returned no DHCP settings.')
    return cfg
  }

  async lan(): Promise<LanSettings> {
    const d = await this.#dhcp()
    const lease = num(d.LeaseTime)
    return {
      routerIp: d.IPAddr ?? '', subnet: d.SubnetMask ?? d.SubMask ?? '', dhcpEnabled: d.ServerEnable === '1',
      rangeStart: d.MinAddress ?? '', rangeEnd: d.MaxAddress ?? '', leaseSec: lease !== undefined && lease > 0 ? lease : undefined,
      dnsAuto: d.DnsServerSource !== '0', dns: [d.DNSServer1, d.DNSServer2].map(ip).filter((s) => s !== undefined),
    }
  }

  async setLan(patch: LanPatch) {
    // Only "0 = manual" is known; the value that means "from the provider" is not.
    if (patch.dnsAuto === true) throw new RouterError('unsupported', 'Switching DNS back to automatic must be done on the router page.')
    const want: Row = {}
    if (patch.dhcpEnabled !== undefined) want.ServerEnable = patch.dhcpEnabled ? '1' : '0'
    if (patch.rangeStart !== undefined) want.MinAddress = patch.rangeStart
    if (patch.rangeEnd !== undefined) want.MaxAddress = patch.rangeEnd
    if (patch.leaseSec !== undefined) want.LeaseTime = String(patch.leaseSec)
    if (patch.dns !== undefined) {
      want.DNSServer1 = patch.dns[0] ?? ''
      want.DNSServer2 = patch.dns[1] ?? ''
    }
    if (patch.dns !== undefined || patch.dnsAuto === false) want.DnsServerSource = '0'
    const cur = await this.#dhcp()
    const v: Row = { ...cur, ...want }
    let fields: [string, string][]
    if (this.#tag) {
      fields = TAG_DHCP.map(([k, fallback]) => {
        const val = v[k] ?? fallback
        if (val === undefined) throw new RouterError('unsupported', `The router did not report ${k}, so nothing was changed.`)
        return [k, val]
      })
      fields = [['IF_URL_HOST', ''], ...fields, ['_stopFormAutoSubmit', ''], ['_triggerButton', 'Btn_apply']]
      await this.#post('lanMgrIpv4', 'dhcp4s_dhcpbasiccfg_lua.lua', 'Apply', fields)
    } else {
      fields = [['_InstID', cur._InstID ?? ''], ...Object.entries(v).filter(([k]) => k !== '_InstID')]
      await this.#post(...DHCP, 'Apply', fields)
    }
    const now = await this.#dhcp()
    this.#verify(Object.entries(want).every(([k, val]) => (now[k] ?? '') === val || (val === '' && !ip(now[k]))))
  }

  // ---- blocking (a round-the-clock parental rule: works on cable and Wi-Fi)

  async setBlocked?(mac: string, blocked: boolean, name: string) {
    const m = normMac(mac)
    const mine = async () => rows(await this.#read(...PARENT)).filter((r) => isAlwaysBlock(r) && r.ChildId && normMac(r.ChildId) === m)
    const found = await mine()
    const fields = (r: Row): [string, string][] => [['_InstID', r._InstID!], ...Object.entries(r).filter(([k]) => k !== '_InstID')]
    if (!blocked) {
      for (const r of found) await this.#post(...PARENT, 'Delete', fields(r))
    } else if (found[0]) {
      await this.#post(...PARENT, 'Apply', fields({ ...found[0], Enable: '1' }))
    } else {
      await this.#post(...PARENT, 'Apply', [
        ['Enable', '1'], ['_InstID', '-1'], ['ChildId', m], ['Week', '127'], ['Name', safeName(name, m)],
        ['StartHour', '0'], ['StartMin', '0'], ['EndHour', '23'], ['EndMin', '59'], ['FilterMode', 'NotAllowed'],
      ])
    }
    this.#verify((await mine()).some((r) => r.Enable !== '0') === blocked)
  }

  // ---- port forwarding

  async forwards?(): Promise<PortForward[]> {
    return rows(await this.#read(...FORWARD)).map((r) => ({
      id: r._InstID!, name: r.Alias ?? '', enabled: r.Enable === '1',
      protocol: r.Protocol === 'TCP' || r.Protocol === 'UDP' ? r.Protocol : 'TCP/UDP',
      externalStart: Number(r.ExternalPort), externalEnd: Number(r.ExternalPortEndRange || r.ExternalPort),
      internalIp: r.InternalClient ?? '', internalPort: Number(r.InternalPort),
    }))
  }

  async addForward?(f: Omit<PortForward, 'id'>) {
    const port = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535
    const internalEnd = f.internalPort + f.externalEnd - f.externalStart
    if (![f.externalStart, f.externalEnd, f.internalPort, internalEnd].every(port) || f.externalEnd < f.externalStart ||
      !/^(\d{1,3}\.){3}\d{1,3}$/.test(f.internalIp)) throw new RouterError('invalid', 'Check the ports and the device address.')
    const before = new Set((await this.forwards!()).map((x) => x.id))
    await this.#post(...FORWARD, 'Apply', [
      ['Enable', f.enabled ? '1' : '0'], ['_InstID', '-1'], ['RemoteHost', ''], ['RemoteHostEndRange', ''], ['AllInterface', ''], ['Interface', ''],
      ['Alias', f.name.replace(/[^\w-]/g, '').slice(0, 28) || `rule${f.externalStart}`],
      ['Protocol', f.protocol === 'TCP/UDP' ? 'BOTH' : f.protocol], ['InternalClient', f.internalIp],
      ['ExternalPort', String(f.externalStart)], ['ExternalPortEndRange', String(f.externalEnd)],
      ['InternalPort', String(f.internalPort)], ['InternalPortEndRange', String(internalEnd)],
    ])
    this.#verify((await this.forwards!()).some((x) => !before.has(x.id) && x.externalStart === f.externalStart && x.internalIp === f.internalIp))
  }

  async removeForward?(id: string) {
    const r = rows(await this.#read(...FORWARD)).find((x) => x._InstID === id)
    if (!r) throw new RouterError('invalid', 'No such port forward.')
    await this.#post(...FORWARD, 'Delete', [['_InstID', id], ...Object.entries(r).filter(([k]) => k !== '_InstID')])
    this.#verify(!(await this.forwards!()).some((x) => x.id === id))
  }

  // ---- system

  async changePassword?(oldPw: string, newPw: string) {
    if (!/^[\x21-\x7e]{8,}$/.test(newPw)) throw new RouterError('invalid', 'The new password needs at least 8 Latin characters.')
    const user = this.#creds?.username
    const acc = rows(await this.#read('ManagDiag_AccountManag', 'accountManag')).find((a) => a.Username === user)
    if (!acc) throw new RouterError('unsupported', 'The router does not let this account change its password.')
    await this.#post('ManagDiag_AccountManag', 'accountManag', 'Apply', [
      ['_InstID', acc._InstID!], ['Right', acc.Right ?? ''], ['Username', acc.Username!], ['Password', oldPw], ['NewPassword', newPw],
    ])
    this.#creds = { username: user!, password: newPw }
  }

  async reboot() {
    if (this.#tag) {
      await this.#post('rebootAndReset', 'devmgr_restartmgr_lua.lua', 'Restart', [['Btn_restart', '']])
    } else {
      await this.#post('ManagDiag_DeviceManag', 'deviceManag', 'Restart', [])
    }
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: '/' }
  }
}

export const zte: Family = {
  id: 'zte',
  models: ['ZXHN H188A', 'ZXHN H168N V3.5', 'ZXHN H168N V3.1', 'ZXHN H288A', 'ZXHN F680'],
  detect(landing) {
    const t = landing.text
    if (!/ZXHN|ZTE/i.test(`${landing.headers.server ?? ''} ${t}`)) return null
    const title = (t.match(/<title[^>]*>([^<]*)/i)?.[1] ?? '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    const model = title.match(/\b(?:H188A|H168N(?:[ _]V\d\.\d)?|H288A|F680)\b/i)?.[0]
    return model ? `ZXHN ${model}` : /Frm_Username|_sessionTmpToken/.test(t) ? 'ZXHN' : null
  },
  create: (http) => new Zte(http),
}
