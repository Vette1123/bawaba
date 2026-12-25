import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import type { Family } from './registry.ts'
import type { Reply, RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type LineStats,
  type MobileInfo, type PortForward, type RouterInfo, type Sms, type Toggle, type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * Huawei HiLink (4G/5G home routers and MiFi): XML under /api/, a SessionID cookie and rotating __RequestVerificationToken headers.
 * Protocol facts from the huawei-lte-api project's documentation of the web UI; no code taken from it.
 */
export type Xml = string | { [tag: string]: Xml | Xml[] }
type Node = { [tag: string]: Xml | Xml[] }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e: string) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()]!
  const code = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
  return code <= 0x10ffff ? String.fromCodePoint(code) : all
})

/** For these flat documents only: no attributes, no DTD, no custom entities. */
export function parseXml(text: string): Node {
  const root: Node = {}
  const stack: { tag: string; node: Node; text: string }[] = [{ tag: '', node: root, text: '' }]
  const close = () => {
    const el = stack.pop()!
    const parent = stack.at(-1)!.node
    const value: Xml = Object.keys(el.node).length ? el.node : decode(el.text)
    const had = Object.hasOwn(parent, el.tag) ? parent[el.tag] : undefined
    if (had === undefined) parent[el.tag] = value
    else if (Array.isArray(had)) had.push(value)
    else parent[el.tag] = [had, value]
  }
  for (const [token] of text.matchAll(/<[^<>]*>|[^<]+/g)) {
    if (token[0] !== '<') stack.at(-1)!.text += token
    else if (token[1] === '?' || token[1] === '!') continue
    else if (token[1] === '/') { if (stack.length > 1) close() }
    else {
      const tag = /^<([A-Za-z_][\w.-]*)/.exec(token)?.[1]
      if (!tag || tag === '__proto__') continue
      stack.push({ tag, node: {}, text: '' })
      if (token.endsWith('/>')) close()
    }
  }
  while (stack.length > 1) close()
  return root
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const xml = (v: Xml | Xml[], tag: string): string =>
  Array.isArray(v) ? v.map((x) => xml(x, tag)).join('')
    : `<${tag}>${typeof v === 'string' ? escape(v) : Object.entries(v).map(([k, x]) => xml(x, k)).join('')}</${tag}>`

const obj = (v: unknown): Node => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Node) : {})
/** The entries under <Wrapper><Item/>…</Wrapper>, whether the router sent none, one or many. */
const items = (v: unknown, tag: string): Node[] => {
  const x = obj(v)[tag]
  return (Array.isArray(x) ? x : x === undefined ? [] : [x]).map(obj).filter((n) => Object.keys(n).length)
}
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
/** Values carry units and bounds: "-95dBm", ">=30dB". */
const num = (v: unknown) => {
  const m = /-?\d+(\.\d+)?/.exec(str(v))
  return m ? Number(m[0]) : undefined
}
const mac = (v: unknown) => (/^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i.test(str(v)) ? normMac(str(v)) : undefined)
const ip = (v: unknown) => str(v).split(';')[0]!

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const b64 = (s: string) => Buffer.from(s).toString('base64')
const hmac = (key: string | Buffer, data: string | Buffer) => createHmac('sha256', key).update(data).digest()

/** The web UI swaps HMAC key and message compared with RFC 5802; the router rejects the textbook version. */
export function scram(password: string, salt: string, iterations: number, first: string, server: string) {
  const auth = `${first},${server},${server}`
  const salted = pbkdf2Sync(password, Buffer.from(salt, 'hex'), iterations, 32, 'sha256')
  const clientKey = hmac('Client Key', salted)
  const signature = hmac(auth, createHash('sha256').update(clientKey).digest())
  return {
    proof: Buffer.from(clientKey.map((b, i) => b ^ signature[i]!)).toString('hex'),
    serverSignature: hmac(auth, hmac('Server Key', salted)).toString('hex'),
  }
}

const TOKEN_ERRORS = [125001, 125002, 125003]
const NO_RIGHTS = 100003
const NOT_SUPPORTED = 100002

const hilink = (code: number) => {
  const detail = { hilink: code }
  if (code === 108001 || code === 108002 || code === 108006) return new RouterError('bad_credentials', 'The router refused that username or password.', detail)
  if (code === 108007) return new RouterError('locked', 'Too many wrong passwords. The router is locked for a few minutes.', detail)
  if (code === 108003) return new RouterError('session_busy', 'Someone else is signed in to the router.', detail)
  if (code === 115002) return new RouterError('rejected', 'The router wants its password changed first, on its own page.', detail)
  if (code === NOT_SUPPORTED) return new RouterError('unsupported', 'This router does not offer that.', detail)
  return new RouterError('rejected', `The router refused the request (${code}).`, detail)
}
const codeOf = (e: unknown) => (e instanceof RouterError ? (e.detail.hilink as number | undefined) : undefined)
/** A page or field some firmwares lack must not break the rest of a reading. */
const optional = async (p: Promise<Node>): Promise<Node> => p.catch((e) => {
  // Only the router declining this page: a refused or blocked sign-in carries a code too and must surface.
  if (!(e instanceof RouterError && (e.code === 'unsupported' || (e.code === 'rejected' && codeOf(e) !== undefined)))) throw e
  return {}
})
const stuck = () => new RouterError('rejected', 'The router did not keep the change.')

// NetworkMode ids as the router stores them
const MODES: Record<string, string> = { '00': 'auto', '01': '2G', '02': '3G', '03': '4G', '0201': '3G/2G', '0301': '4G/2G', '0302': '4G/3G' }
const PROTOCOLS: Record<string, PortForward['protocol']> = { '6': 'TCP', '17': 'UDP', '0': 'TCP/UDP' }
const SLOTS = 10
const MASKED = /^\*+$/
const ipv4 = (s: string) => s.split('.').reduce((a, b) => a * 256 + Number(b), 0)
/** A pool outside the router's own subnet leaves every device without an address. */
function checkRange(router: string, netmask: string, start: string, end: string) {
  const net = (s: string) => (ipv4(s) & ipv4(netmask)) >>> 0
  if (net(start) !== net(router) || net(end) !== net(router) || ipv4(start) > ipv4(end)) {
    throw new RouterError('invalid', 'The address range must be inside the router\'s own network, first address before last.')
  }
}

function generation(type: number | undefined) {
  if (!type) return undefined
  if (type === 111) return '5G'
  if (type === 1011) return '4G+'
  if (type === 19 || type === 101) return '4G'
  if (type <= 3) return '2G'
  // WCDMA, HSPA, TD-SCDMA and EVDO ids; anything else is left unnamed.
  return type <= 18 || (type >= 41 && type <= 65) ? '3G' : undefined
}

const forwardId = (s: Node) => ['VirtualServerProtocol', 'VirtualServerWanPort', 'VirtualServerWanEndPort', 'VirtualServerIPAddress', 'VirtualServerLanPort'].map((k) => str(s[k])).join(':')

/** MACs in one SSID's filter, with the slot names the web UI uses. */
const filtered = (ssid: Node) => Array.from({ length: SLOTS }, (_, i) => ({ mac: mac(ssid[`WifiMacFilterMac${i}`]), name: str(ssid[`wifihostname${i}`]) }))
  .filter((x): x is { mac: string; name: string } => !!x.mac)

export class HuaweiLte implements Driver {
  readonly family = 'huawei-lte'
  #http: RouterHttp
  #tokens: string[] = []
  #creds: Credentials | undefined
  #signedInAt = 0
  #wanIp = ''

  constructor(http: RouterHttp) {
    this.#http = http
  }

  /** One exchange: token in, new tokens out, XML errors thrown with their code. */
  async #send(path: string, body?: Node): Promise<Node> {
    const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' }
    if (body) {
      if (!this.#tokens.length) await this.#freshToken()
      headers.__RequestVerificationToken = this.#tokens.shift() ?? ''
      headers['Content-Type'] = 'application/xml'
    }
    const r = await this.#http.request(`/api/${path}`, body ? { method: 'POST', headers, body: `<?xml version="1.0" encoding="UTF-8"?>${xml(body, 'request')}` } : { headers })
    const one = r.headers.__requestverificationtokenone
    const next = one ? [one, r.headers.__requestverificationtokentwo] : [r.headers.__requestverificationtoken]
    const fresh = next.flatMap((t) => String(t ?? '').split('#')).filter(Boolean)
    // A sign-in answers with a whole new list; the older tokens die with the anonymous session.
    if (fresh.length > 2 || /^user\/(login|authentication_login)$/.test(path)) this.#tokens = fresh.length ? fresh : []
    else this.#tokens.push(...fresh)
    const doc = parseXml(r.text)
    if (doc.error !== undefined) throw hilink(Number(str(obj(doc.error).code)) || 0)
    if (doc.response === undefined) throw hilink(NOT_SUPPORTED) // unknown paths redirect to the home page
    return obj(doc.response)
  }

  async #freshToken() {
    const t = await this.#send('webserver/SesTokInfo')
    const session = str(t.SesInfo).replace(/^SessionID=/, '')
    if (session && !this.#http.cookies.has('SessionID')) this.#http.cookies.set('SessionID', session)
    this.#tokens = [str(t.TokInfo)]
  }

  /** A refused request was not applied, so it is safe to send again: first with a new token, then with a new session. */
  async #call(path: string, body?: Node): Promise<Node> {
    let relogged = false
    let retokened = false
    for (;;) {
      try {
        return await this.#send(path, body)
      } catch (e) {
        const code = codeOf(e)
        if (code !== NO_RIGHTS && !TOKEN_ERRORS.includes(code!)) throw e
        if (code !== NO_RIGHTS && !retokened) {
          retokened = true
          this.#tokens = []
          continue
        }
        // Signed in and still no rights: this firmware keeps the page from us.
        if (code === NO_RIGHTS && str((await optional(this.#send('user/state-login'))).State) === '0') throw new RouterError('unsupported', 'This router does not allow that.')
        if (relogged || !this.#creds) throw new RouterError('expired', 'The router ended the session.')
        relogged = true
        await this.#again()
      }
    }
  }

  /** At most one automatic sign-in in two minutes, so someone on the router's own page is not thrown out over and over. */
  async #again() {
    const busy = () => new RouterError('session_busy', 'Someone else is signed in to the router. Bawaba will try again shortly.')
    if (Date.now() - this.#signedInAt < 120_000) throw busy()
    try {
      await this.login(this.#creds!)
    } catch (e) {
      const code = (e as RouterError).code
      if (code === 'session_busy') this.#signedInAt = Date.now()
      // A refused password must never be sent again by the next poll: a few of those lock the router.
      else if (code !== 'unreachable') this.#creds = undefined
      throw e
    }
  }

  async login(c: Credentials) {
    this.#http.cookies.clear()
    this.#tokens = []
    await this.#freshToken()
    // Any other error here is not proof that no password is needed.
    const state = await this.#send('user/state-login').catch((e: RouterError): Node => {
      if (e.code !== 'unsupported') throw e
      return {}
    })
    // No sign-in at all on this stick, or none required.
    if (str(state.State) === '0' || state.State === undefined) {
      this.#creds = c
      return
    }
    const username = c.username || 'admin'
    const type = str(state.password_type) || '0'
    const extern = state.extern_password_type
    const useScram = extern === undefined ? type === '4' : str(extern) === '1'
    if (!useScram || !(await this.#loginScram(username, c.password))) {
      if (!this.#tokens.length) await this.#freshToken()
      const password = type === '4' ? b64(sha256(username + b64(sha256(c.password)) + this.#tokens[0])) : b64(c.password)
      await this.#send('user/login', { Username: username, Password: password, password_type: type })
    }
    this.#creds = { ...c, known: true }
    this.#signedInAt = Date.now()
  }

  /** false when the router has no challenge to give, so the older sign-in applies. */
  async #loginScram(username: string, password: string) {
    const first = randomBytes(32).toString('hex')
    let challenge: Node
    try {
      challenge = await this.#send('user/challenge_login', { username, firstnonce: first, mode: '1' })
    } catch (e) {
      if (codeOf(e) === NOT_SUPPORTED || codeOf(e) === NO_RIGHTS) return false
      throw e
    }
    const salt = str(challenge.salt)
    const server = str(challenge.servernonce)
    const iterations = Number(str(challenge.iterations))
    if (!salt || !server || !(iterations > 0 && iterations <= 1_000_000)) return false
    const s = scram(password, salt, iterations, first, server)
    const r = await this.#send('user/authentication_login', { clientproof: s.proof, finalnonce: server })
    if (str(r.serversignature) !== s.serverSignature) throw new RouterError('rejected', 'The router could not prove it knows the password.')
    return true
  }

  async logout() {
    this.#creds = undefined
    await this.#send('user/logout', { Logout: '1' }).catch(() => {})
    this.#http.cookies.clear()
    this.#tokens = []
  }

  async info(): Promise<RouterInfo> {
    let d = await optional(this.#call('device/information'))
    this.#wanIp = str(d.WanIPAddress)
    if (!d.DeviceName) d = await optional(this.#call('device/basic_information'))
    return {
      model: str(d.DeviceName) || str(d.devicename) || 'Huawei LTE router',
      vendor: 'Huawei',
      firmware: str(d.SoftwareVersion) || undefined,
      hardware: str(d.HardwareVersion) || undefined,
      serial: str(d.SerialNumber) || undefined,
      mac: mac(d.MacAddress1),
      uptimeSec: num(d.uptime),
    }
  }

  async #filters() {
    return items((await optional(this.#call('wlan/multi-macfilter-settings'))).Ssids, 'Ssid')
  }

  async devices(): Promise<Device[]> {
    const found = new Map<string, Device>()
    const wlan = items((await optional(this.#call('wlan/host-list'))).Hosts, 'Host')
    const lan = items((await optional(this.#call('lan/HostInfo'))).Hosts, 'Host')
    for (const [h, wireless] of [...lan.map((h) => [h, false] as const), ...wlan.map((h) => [h, true] as const)]) {
      const id = mac(h.MacAddress)
      if (!id) continue
      const was = found.get(id)
      const frequency = str(h.Frequency)
      const band: Band = str(h.InterfaceType) === 'Ethernet' ? 'lan' : frequency.startsWith('2.4') ? '2.4' : frequency.startsWith('5') ? '5' : (was?.band ?? 'unknown')
      found.set(id, {
        mac: id,
        ip: ip(h.IpAddress) || was?.ip || '',
        hostname: str(h.ActualName) || str(h.HostName) || was?.hostname || '',
        band,
        online: wireless || str(h.Active) !== '0',
        blocked: false,
        connectedSec: num(h.AssociatedTime) ?? was?.connectedSec,
      })
    }
    for (const ssid of await this.#filters()) {
      if (str(ssid.WifiMacFilterStatus) !== '2') continue
      for (const b of filtered(ssid)) {
        const d = found.get(b.mac)
        if (d) d.blocked = true
        else found.set(b.mac, { mac: b.mac, ip: '', hostname: b.name, band: 'unknown', online: false, blocked: true })
      }
    }
    return [...found.values()]
  }

  async line(): Promise<LineStats> {
    const status = await this.#call('monitoring/status')
    const signal = await optional(this.#call('device/signal'))
    const plmn = await optional(this.#call('net/current-plmn'))
    const mode = generation(num(status.CurrentNetworkTypeEx) || num(status.CurrentNetworkType))
    const band = str(signal.band)
    return {
      kind: 'cellular',
      up: str(status.ConnectionStatus) === '901',
      mode,
      operator: str(plmn.FullName) || str(plmn.ShortName) || undefined,
      // On 5G a bare number may be the 4G anchor or the 5G carrier, so it is left out.
      band: !band ? undefined : !/^\d+$/.test(band) ? band : mode === '5G' ? undefined : `B${band}`,
      rsrpDbm: num(signal.rsrp) ?? num(signal.nrrsrp),
      rsrqDb: num(signal.rsrq) ?? num(signal.nrrsrq),
      sinrDb: num(signal.sinr) ?? num(signal.nrsinr),
      bars: num(status.SignalIcon) ?? num(status.SignalIconNr),
    }
  }

  async wan(): Promise<WanStatus> {
    const status = await this.#call('monitoring/status')
    const traffic = await optional(this.#call('monitoring/traffic-statistics'))
    // Firmwares that leave it out of the status have it in the information page, which info() already reads.
    const wanIp = str(status.WanIPAddress) || this.#wanIp
    const dns = [str(status.PrimaryDns), str(status.SecondaryDns)].filter(Boolean)
    return {
      connected: str(status.ConnectionStatus) === '901',
      type: 'cellular',
      ip: wanIp || undefined,
      dns: dns.length ? dns : undefined,
      uptimeSec: num(traffic.CurrentConnectTime),
      rxBytes: num(traffic.CurrentDownload),
      txBytes: num(traffic.CurrentUpload),
    }
  }

  async mobile(): Promise<MobileInfo> {
    const status = await this.#call('monitoring/status')
    const sim = num((await optional(this.#call('pin/status'))).SimState)
    const month = await optional(this.#call('monitoring/month_statistics'))
    const network = str((await optional(this.#call('net/net-mode'))).NetworkMode)
    const reported = obj((await optional(this.#call('net/net-mode-list'))).AccessList).Access
    const access = (Array.isArray(reported) ? reported : reported === undefined ? [] : [reported]).map(str)
    const options = access.map((a) => MODES[a]).filter((x): x is string => !!x)
    return {
      sim: sim === 255 || sim === 256 ? 'missing' : sim === 260 ? 'pin' : sim === 261 ? 'puk' : sim === undefined ? undefined : 'ok',
      roaming: status.RoamingStatus === undefined ? undefined : str(status.RoamingStatus) === '1',
      monthRxBytes: num(month.CurrentMonthDownload),
      monthTxBytes: num(month.CurrentMonthUpload),
      network: network ? (MODES[network] ?? network) : undefined,
      networkOptions: network && options.length ? options : undefined,
    }
  }

  async setNetwork(network: string) {
    const id = Object.keys(MODES).find((k) => MODES[k] === network)
    if (!id) throw new RouterError('invalid', 'Unknown network choice.')
    const now = await this.#call('net/net-mode')
    if (!str(now.NetworkBand) || !str(now.LTEBand)) throw new RouterError('unsupported', 'This router does not report its bands, so the network choice cannot be changed safely.')
    await this.#call('net/net-mode', { NetworkMode: id, NetworkBand: str(now.NetworkBand), LTEBand: str(now.LTEBand) })
    if (str((await this.#call('net/net-mode')).NetworkMode) !== id) throw stuck()
  }

  async messages(): Promise<Sms[]> {
    const r = await this.#call('sms/sms-list', { PageIndex: '1', ReadCount: '50', BoxType: '1', SortType: '0', Ascending: '0', UnreadPreferred: '0' })
    return items(r.Messages, 'Message').map((m) => ({
      id: str(m.Index),
      from: str(m.Phone),
      text: typeof m.Content === 'string' ? m.Content : '',
      at: Date.parse(str(m.Date).replace(' ', 'T')) || 0,
      unread: str(m.Smstat) === '0',
    })).sort((a, b) => b.at - a.at)
  }

  async #ssids() {
    return items((await this.#call('wlan/multi-basic-settings')).Ssids, 'Ssid')
  }

  #network(s: Node): WifiNetwork {
    const password = str(s.WifiWpapsk)
    return {
      id: str(s.ID) || str(s.Index),
      band: /Radio\.2\./.test(str(s.ID)) ? '5' : '2.4',
      ssid: typeof s.WifiSsid === 'string' ? s.WifiSsid : '',
      enabled: str(s.WifiEnable) === '1',
      hidden: s.WifiBroadcast === undefined ? undefined : str(s.WifiBroadcast) === '0',
      guest: str(s.wifiisguestnetwork) === '1',
      password: password && !MASKED.test(password) ? password : undefined,
      security: str(s.WifiAuthmode) || undefined,
    }
  }

  async wifi() {
    return (await this.#ssids()).map((s) => this.#network(s))
  }

  async setWifi(id: string, patch: WifiPatch) {
    const ssids = await this.#ssids()
    // The router takes all networks back at once. One whose key it hides could come out of that with no key at all.
    const hidden = ssids.some((s) => !/^(open|none)?$/i.test(str(s.WifiAuthmode)) && (!str(s.WifiWpapsk) || MASKED.test(str(s.WifiWpapsk))))
    if (hidden) throw new RouterError('unsupported', 'This router hides its Wi-Fi password, so a change from here could remove it. Use the router’s own page.')
    const target = ssids.find((s) => this.#network(s).id === id)
    if (!target) throw new RouterError('invalid', 'No such Wi-Fi network.')
    const change: Record<string, string> = {}
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      if (key === 'ssid') change.WifiSsid = String(value)
      else if (key === 'enabled') change.WifiEnable = value ? '1' : '0'
      else if (key === 'hidden') change.WifiBroadcast = value ? '0' : '1'
      else if (key === 'password') change.WifiWpapsk = String(value)
      else throw new RouterError('unsupported', `Bawaba cannot change ${key} on this router.`)
    }
    Object.assign(target, change)
    await this.#call('wlan/multi-basic-settings', { Ssids: { Ssid: ssids }, WifiRestart: '1' })
    const after = (await this.#ssids()).find((s) => this.#network(s).id === id) ?? {}
    for (const [key, value] of Object.entries(change)) {
      // Firmwares that hide the key after saving cannot be checked on it.
      if (key === 'WifiWpapsk' && (!str(after[key]) || MASKED.test(str(after[key])))) continue
      if (after[key] !== value) throw stuck()
    }
  }

  async lan(): Promise<LanSettings> {
    const d = await this.#call('dhcp/settings')
    return {
      routerIp: str(d.DhcpIPAddress),
      subnet: str(d.DhcpLanNetmask),
      dhcpEnabled: str(d.DhcpStatus) === '1',
      rangeStart: str(d.DhcpStartIPAddress),
      rangeEnd: str(d.DhcpEndIPAddress),
      leaseSec: num(d.DhcpLeaseTime),
      dnsAuto: str(d.DnsStatus) !== '0',
      dns: [str(d.PrimaryDns), str(d.SecondaryDns)].filter(Boolean),
    }
  }

  /** The firmware replaces the whole DHCP block on a write, so it goes back as reported plus the changes. */
  async setLan(patch: LanPatch) {
    const change: Record<string, string> = {}
    if (patch.dhcpEnabled !== undefined) change.DhcpStatus = patch.dhcpEnabled ? '1' : '0'
    if (patch.rangeStart !== undefined) change.DhcpStartIPAddress = patch.rangeStart
    if (patch.rangeEnd !== undefined) change.DhcpEndIPAddress = patch.rangeEnd
    if (patch.leaseSec !== undefined) change.DhcpLeaseTime = String(patch.leaseSec)
    if (patch.dnsAuto !== undefined) change.DnsStatus = patch.dnsAuto ? '1' : '0'
    if (patch.dns !== undefined && patch.dnsAuto !== true) {
      change.DnsStatus = '0'
      change.PrimaryDns = patch.dns[0] ?? ''
      change.SecondaryDns = patch.dns[1] ?? ''
    }
    const now = await this.#call('dhcp/settings')
    if (['DhcpIPAddress', 'DhcpLanNetmask', 'DhcpStatus', 'DhcpStartIPAddress', 'DhcpEndIPAddress'].some((k) => !str(now[k]))) {
      throw new RouterError('unsupported', 'This router does not report its LAN settings.')
    }
    if (patch.rangeStart !== undefined || patch.rangeEnd !== undefined) {
      const next = { ...now, ...change }
      checkRange(str(next.DhcpIPAddress), str(next.DhcpLanNetmask), str(next.DhcpStartIPAddress), str(next.DhcpEndIPAddress))
    }
    if (change.DnsStatus !== undefined && now.DnsStatus === undefined) throw new RouterError('unsupported', 'This router does not let its DNS servers be set.')
    await this.#call('dhcp/settings', { ...now, ...change })
    const after = await this.#call('dhcp/settings')
    if (Object.entries(change).some(([k, v]) => str(after[k]) !== v)) throw stuck()
  }

  /** Wi-Fi only: the router's filter cannot cut a cabled device. */
  async setBlocked(target: string, blocked: boolean, name: string) {
    const id = normMac(target)
    const ssids = await this.#filters()
    if (!ssids.length) throw new RouterError('unsupported', 'This router does not offer a Wi-Fi block list.')
    // 0 off, 1 allow only listed, 2 block listed. Anything else has an unknown effect.
    if (ssids.some((s) => str(s.WifiMacFilterStatus) === '1')) throw new RouterError('unsupported', 'The router is set to allow only listed devices. Change that on its own page first.')
    if (ssids.some((s) => !['0', '2'].includes(str(s.WifiMacFilterStatus)))) throw new RouterError('unsupported', 'This router reports a block list Bawaba does not understand.')
    if (blocked) {
      const wired = items((await optional(this.#call('lan/HostInfo'))).Hosts, 'Host').some((h) => mac(h.MacAddress) === id && str(h.InterfaceType) === 'Ethernet')
      if (wired) throw new RouterError('unsupported', 'This router can only block Wi-Fi devices.')
    }
    let changed = false
    for (const s of ssids) {
      // Entries left in a switched-off filter must not come alive when it is switched on.
      const list = str(s.WifiMacFilterStatus) === '2' ? filtered(s) : []
      const next = list.filter((x) => x.mac !== id)
      if (blocked) next.push({ mac: id, name })
      else if (next.length === list.length) continue
      if (next.length > SLOTS) throw new RouterError('limit_reached', `The router's block list holds ${SLOTS} devices.`)
      if (blocked) s.WifiMacFilterStatus = '2'
      changed = true
      for (let i = 0; i < SLOTS; i++) {
        s[`WifiMacFilterMac${i}`] = next[i]?.mac ?? ''
        s[`wifihostname${i}`] = next[i]?.name ?? ''
      }
    }
    if (!changed) return
    await this.#call('wlan/multi-macfilter-settings', { Ssids: { Ssid: ssids } })
    const after = await this.#filters()
    const listed = (s: Node) => str(s.WifiMacFilterStatus) === '2' && filtered(s).some((x) => x.mac === id)
    if (blocked ? !after.length || !after.every(listed) : after.some(listed)) throw stuck()
  }

  async #servers() {
    return items((await this.#call('security/virtual-servers')).Servers, 'Server')
  }

  async forwards(): Promise<PortForward[]> {
    return (await this.#servers()).map((s) => ({
      id: forwardId(s),
      name: str(s.VirtualServerIPName),
      enabled: str(s.VirtualServerStatus) === '1',
      protocol: PROTOCOLS[str(s.VirtualServerProtocol)] ?? 'TCP/UDP',
      externalStart: num(s.VirtualServerWanPort) ?? 0,
      externalEnd: num(s.VirtualServerWanEndPort) || (num(s.VirtualServerWanPort) ?? 0),
      internalIp: str(s.VirtualServerIPAddress),
      internalPort: num(s.VirtualServerLanPort) ?? 0,
    }))
  }

  async #saveServers(list: Node[]) {
    await this.#call('security/virtual-servers', { Servers: list.length ? { Server: list } : '' })
    const after = (await this.#servers()).map(forwardId).sort().join()
    if (after !== list.map(forwardId).sort().join()) throw stuck()
  }

  async addForward(f: Omit<PortForward, 'id'>) {
    await this.#saveServers([...(await this.#servers()), {
      VirtualServerIPName: f.name,
      VirtualServerStatus: f.enabled ? '1' : '0',
      VirtualServerRemoteIP: '',
      VirtualServerWanPort: String(f.externalStart),
      VirtualServerWanEndPort: String(f.externalEnd),
      VirtualServerLanPort: String(f.internalPort),
      VirtualServerLanEndPort: String(f.internalPort + f.externalEnd - f.externalStart),
      VirtualServerIPAddress: f.internalIp,
      VirtualServerProtocol: Object.keys(PROTOCOLS).find((k) => PROTOCOLS[k] === f.protocol)!,
    }])
  }

  async removeForward(id: string) {
    const list = await this.#servers()
    const next = list.filter((s) => forwardId(s) !== id)
    if (next.length === list.length) throw new RouterError('invalid', 'No such port forward.')
    await this.#saveServers(next)
  }

  async toggles(): Promise<Toggle[]> {
    const out: Toggle[] = []
    for (const [id, path, field] of TOGGLES) {
      const value = str((await optional(this.#call(path)))[field])
      if (value === '0' || value === '1') out.push({ id, value, options: ['0', '1'] })
    }
    return out
  }

  async setToggle(id: string, value: string) {
    const t = TOGGLES.find((x) => x[0] === id)
    if (!t || (value !== '0' && value !== '1')) throw new RouterError('invalid', 'Unknown setting.')
    const [, path, field] = t
    await this.#call(path, { [field]: value })
    if (str((await this.#call(path))[field]) !== value) throw stuck()
  }

  async reboot() {
    await this.#call('device/control', { Control: '1' })
  }

  native() {
    return { cookie: this.#http.cookieHeader(), path: '/html/home.html' }
  }
}

const TOGGLES = [['upnp', 'security/upnp', 'UpnpStatus'], ['mobile_data', 'dialup/mobile-dataswitch', 'dataswitch']] as const

export const huaweiLte: Family = {
  id: 'huawei-lte',
  models: [
    'B310', 'B311', 'B312', 'B315s-608', 'B320-923', 'B525', 'B528', 'B535', 'B612', 'B618', 'B628', 'B818',
    'H112', 'H122', 'H138', 'H155', 'E5573', 'E5577', 'E5783',
  ],
  async detect(_landing: Reply, probe) {
    const token = await probe('/api/webserver/SesTokInfo')
    if (!token || !/<response>[\s\S]*<SesInfo>[\s\S]*<TokInfo>/.test(token.text)) return null
    const basic = await probe('/api/device/basic_information')
    return (basic && str(obj(parseXml(basic.text).response).devicename)) || 'Huawei LTE router'
  },
  create: (http) => new HuaweiLte(http),
}
