import { constants, createCipheriv, createDecipheriv, createHash, createPublicKey, publicEncrypt, randomInt, type KeyObject } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type LineStats,
  type PortForward, type RouterInfo, type Toggle, type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * TP-Link Archer VR web UI: an "act" list posted to /cgi_gdpr, AES-128-CBC encrypted, signed with the router's
 * 512-bit RSA key (no padding), authorised by a session cookie plus a TokenID header. Older firmware (Archer C5 v4)
 * takes the same list unencrypted on /cgi?types. There is no device blocking: the access control mode field is unverified.
 */
const GET = 1, SET = 2, ADD = 3, DEL = 4, GL = 5, GS = 6, OP = 7, CGI = 8
interface Act { type: number; oid: string; attrs?: string[]; stack?: string; pstack?: string }
type Item = Record<string, string>
const ZERO = '0,0,0,0,0,0'

const num = (s: string | undefined) => {
  const n = Number(s)
  return s && Number.isFinite(n) ? n : undefined
}
const tenths = (s: string | undefined) => (num(s) === undefined ? undefined : num(s)! / 10)
const b64url = (hex: string) => Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex').toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const digits = () => String(Date.now() * 1000 + randomInt(1000)).slice(0, 16)
/** Replies spell attributes in the router's own capitalisation, which differs between builds. */
const low = (i: Item): Item => Object.fromEntries(Object.entries(i).map(([k, v]) => [k.toLowerCase(), v]))
const invalid = (m: string) => new RouterError('invalid', m)
const rejected = () => new RouterError('rejected', 'The router did not keep the change.')
const ipNum = (ip: string) => {
  const p = ip.split('.')
  if (p.length !== 4 || !p.every((x) => /^\d{1,3}$/.test(x) && Number(x) < 256)) throw invalid(`Not an IP address: ${ip.slice(0, 20)}`)
  return p.reduce((n, x) => n * 256 + Number(x), 0)
}
const PROTOCOLS = { TCP: 'TCP', UDP: 'UDP', 'TCP/UDP': 'TCP or UDP' } as const
const MAPPINGS = { ip: 'WAN_IP_CONN', ppp: 'WAN_PPP_CONN' } as const
const ret = (text: string) => num(text.match(/\$\.ret=(\d+)|"ret"\s*:\s*"?(\d+)/)?.slice(1).find(Boolean))

/** Response blocks `[stack]actIndex` followed by key=value lines, grouped by act. */
function blocks(text: string, count: number): Item[][] {
  const out: Item[][] = Array.from({ length: count }, () => [])
  let item: Item | undefined
  for (const line of text.split('\n').map((l) => l.replace(/\r$/, ''))) {
    if (line.startsWith('[')) {
      const m = line.match(/^\[(\d+,\d+,\d+,\d+,\d+,\d+)\](\d+)/)
      item = m ? { __stack: m[1]! } : undefined
      if (item) out[Number(m![2])]?.push(item)
    } else if (item && line.includes('=')) {
      item[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1)
    }
  }
  return out
}

export class TpLink implements Driver {
  readonly family = 'tplink'
  http: RouterHttp
  #creds: Credentials | null = null
  #again = new SignInAgain()
  #session: { key: string; iv: string; hash: string; rsa: KeyObject; seq: number; token?: string; plain?: boolean } | null = null

  constructor(http: RouterHttp) {
    this.http = http
  }

  async #post(path: string, body: string, token?: string) {
    return this.http.request(`${path}?_=${Date.now()}`, {
      method: 'POST', body, headers: { 'Content-Type': 'text/plain', ...(token ? { TokenID: token } : {}) },
    })
  }

  /** Encrypt, sign, send, decrypt. The sign-in request also hands the router the AES key. */
  async #send(data: string, isLogin: boolean): Promise<{ status: number; text: string; garbled?: boolean }> {
    const s = this.#session!
    if (s.plain) {
      const [types, ...body] = data.split('\r\n')
      const r = await this.http.request(`/cgi?${types}`, {
        method: 'POST', body: body.join('\r\n'), headers: { 'Content-Type': 'text/plain', TokenID: s.token! },
      })
      return { status: r.status, text: r.text }
    }
    const aes = createCipheriv('aes-128-cbc', s.key, s.iv)
    const enc = Buffer.concat([aes.update(data, 'utf8'), aes.final()]).toString('base64')
    const plain = Buffer.from(`${isLogin ? `key=${s.key}&iv=${s.iv}&` : ''}h=${s.hash}&s=${s.seq + enc.length}`)
    let sign = ''
    for (let at = 0; at < plain.length; at += 64) {
      const block = Buffer.alloc(64)
      plain.copy(block, 0, at, at + 64)
      sign += publicEncrypt({ key: s.rsa, padding: constants.RSA_NO_PADDING }, block).toString('hex')
    }
    const r = await this.#post('/cgi_gdpr', `sign=${sign}\r\ndata=${enc}\r\n`, s.token)
    if (r.status !== 200) return { status: r.status, text: r.text }
    try {
      const d = createDecipheriv('aes-128-cbc', s.key, s.iv)
      return { status: 200, text: Buffer.concat([d.update(Buffer.from(r.text, 'base64')), d.final()]).toString('utf8') }
    } catch {
      return { status: 401, text: r.text, garbled: true } // not encrypted with our key: the session is gone
    }
  }

  #encode(acts: Act[]) {
    return `${acts.map((a) => a.type).join('&')}\r\n${acts
      .map((a, i) => `[${a.oid}#${a.stack ?? ZERO}#${a.pstack ?? ZERO}]${i},${a.attrs?.length ?? 0}\r\n${(a.attrs ?? []).join('\r\n')}\r\n`)
      .join('')}`
  }

  async login(c: Credentials) {
    this.#creds = null
    this.#session = null
    this.http.cookies.clear()
    let r = await this.#post('/cgi/getGDPRParm', '')
    const plain = !r.text.includes('var nn=')
    if (plain) r = await this.#post('/cgi/getParm', '')
    const [ee, nn, seq] = ['ee', 'nn', 'seq'].map((k) => r.text.match(new RegExp(`var ${k}="([0-9a-fA-F]+)"`))?.[1])
    if (!ee || nn?.length !== 128 || (!plain && !seq)) throw new RouterError('unsupported', 'The router did not send its sign-in key.')
    const username = c.username || 'admin'
    this.#session = {
      key: digits(), iv: digits(), seq: Number(seq), plain,
      hash: createHash('md5').update(username + c.password).digest('hex'),
      rsa: createPublicKey({ key: { kty: 'RSA', n: b64url(nn), e: b64url(ee) }, format: 'jwk' }),
    }
    const attrs = [`UserName=${username}`, `Passwd=${Buffer.from(c.password, 'utf8').toString('base64')}`]
    let res: { status: number; text: string }
    if (plain) {
      const enc = (v: string) => publicEncrypt({ key: this.#session!.rsa, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(v)).toString('hex')
      const passwd = Buffer.from(c.password, 'utf8').toString('base64')
      if (passwd.length > 53) throw invalid('This router cannot take a password that long.')
      res = await this.http.request(`/cgi/login?UserName=${enc(username)}&Passwd=${enc(passwd)}&Action=1&LoginStatus=0`, { method: 'POST' })
    } else res = await this.#send(this.#encode([{ type: CGI, oid: '/cgi/login', attrs }]), true)
    const code = ret(res.text)
    if (res.status !== 200 || code !== 0) {
      this.#session = null
      const forbid = num(res.text.match(/var currForbidTime=(\d+)/)?.[1]) ?? 0
      const tries = num(res.text.match(/var currAuthTimes=(\d+)/)?.[1]) ?? 0
      if (forbid > 0 || tries >= 5) throw new RouterError('locked', 'Too many wrong passwords. The router is locked for now.', { seconds: forbid })
      throw new RouterError('bad_credentials', 'Wrong username or password.', { code })
    }
    const token = (await this.http.request('/')).text.match(/var token="([^"]+)"/)?.[1]
    if (!token) throw new RouterError('unsupported', 'The router signed in but gave no session token.')
    this.#session.token = token
    this.#creds = c
  }

  async logout() {
    if (!this.#creds) return
    this.#creds = null
    if (this.#session) await this.#send(this.#encode([{ type: CGI, oid: '/cgi/logout' }]), false)
    this.#session = null
    this.http.cookies.clear()
  }

  /** Signs in again once if the router dropped the session, never retrying a refused password. */
  async #acts(acts: Act[]): Promise<Item[][]> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    if (!this.#session) await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
    const data = this.#encode(acts)
    let r = await this.#send(data, false)
    // A change may have landed before the failure, so only reads (and reboot, as before) are sent again.
    const write = acts.some((a) => a.type === SET || a.type === ADD || a.type === DEL)
    // This CGI stack answers 500/406 now and then.
    for (let i = 0; !write && i < 2 && (r.status === 500 || r.status === 406); i++) r = await this.#send(data, false)
    if (write && r.garbled) throw new RouterError('expired', 'The router ended the session before it confirmed the change.')
    if (r.status === 401 || r.status === 403) {
      await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
      r = await this.#send(data, false)
      if (r.status === 401 || r.status === 403) throw new RouterError('expired', 'The router refused the request.')
    }
    const error = num(r.text.match(/\[error\](\d+)/)?.[1])
    if (r.status !== 200 || error !== 0) {
      throw new RouterError('rejected', 'The router rejected the request.', { status: r.status, code: error })
    }
    return blocks(r.text, acts.length)
  }

  async info(): Promise<RouterInfo> {
    const [dev] = await this.#acts([{ type: GET, oid: 'IGD_DEV_INFO', attrs: ['hardwareVersion', 'modelName', 'softwareVersion'] }])
    const usage = await this.#acts([
      { type: GET, oid: 'DAILY_PROC_STAT', attrs: ['CPUUsage'] },
      { type: GET, oid: 'DAILY_MEM_STAT', attrs: ['total', 'free'] },
    ]).catch(() => [])
    const total = num(usage[1]?.[0]?.total), free = num(usage[1]?.[0]?.free)
    return {
      vendor: 'TP-Link', model: dev?.[0]?.modelName || 'Archer VR', firmware: dev?.[0]?.softwareVersion, hardware: dev?.[0]?.hardwareVersion,
      cpuPct: num(usage[0]?.[0]?.CPUUsage),
      memPct: total && free !== undefined ? Math.round((1 - free / total) * 100) : undefined,
    }
  }

  async devices(): Promise<Device[]> {
    const [hosts = []] = await this.#acts([{ type: GL, oid: 'LAN_HOST_ENTRY', attrs: ['IPAddress', 'MACAddress', 'hostName', 'X_TP_ConnType', 'active'] }])
    const bands: Record<string, Band> = { '0': 'lan', '1': '2.4', '2': '2.4', '3': '5', '4': '5' }
    return hosts.filter((h) => h.MACAddress).map((h) => ({
      mac: normMac(h.MACAddress!), ip: h.IPAddress ?? '', hostname: h.hostName ?? '',
      band: bands[h.X_TP_ConnType ?? ''] ?? 'unknown', online: h.active !== '0', blocked: false,
    }))
  }

  async #wlans() {
    const [list = []] = await this.#acts([{
      type: GL, oid: 'LAN_WLAN',
      attrs: ['SSID', 'Enable', 'X_TP_Band', 'SSIDAdvertisementEnabled', 'BeaconType', 'X_TP_PreSharedKey', 'AutoChannelEnable', 'Channel',
        'WPAAuthenticationMode', 'WPAEncryptionModes', 'IEEE11iAuthenticationMode', 'IEEE11iEncryptionModes',
        'WPA3AuthenticationMode', 'WPA3EncryptionModes', 'X_TP_GroupKeyUpdateInterval'],
    }])
    return list.filter((w) => w.__stack).map((raw) => {
      const w = low(raw)
      const band: '2.4' | '5' = w.x_tp_band?.startsWith('5') || (!w.x_tp_band && w.__stack!.split(',')[1] === '2') ? '5' : '2.4'
      return { w, raw, band, stack: w.__stack! }
    }).filter((x) => x.w.ssid)
  }

  async wifi(): Promise<WifiNetwork[]> {
    return (await this.#wlans()).map(({ w, band, stack }) => ({
      id: stack, band, ssid: w.ssid!, enabled: w.enable === '1',
      hidden: w.ssidadvertisementenabled === undefined ? undefined : w.ssidadvertisementenabled === '0',
      password: w.x_tp_presharedkey && !/^\*+$/.test(w.x_tp_presharedkey) ? w.x_tp_presharedkey : undefined,
      security: w.beacontype || undefined,
      channel: w.autochannelenable === '1' ? 0 : num(w.channel),
    }))
  }

  async setWifi(id: string, patch: WifiPatch) {
    const found = (await this.#wlans()).find((x) => x.stack === id)
    if (!found) throw invalid('No such Wi-Fi network.')
    if (['security', 'width', 'powerPct', 'maxClients', 'wps'].some((k) => patch[k as keyof WifiPatch] !== undefined)) {
      throw new RouterError('unsupported', 'This router setting cannot be changed from here.')
    }
    const set: [string, string][] = []
    if (patch.ssid !== undefined) {
      if (!patch.ssid || Buffer.byteLength(patch.ssid) > 32) throw invalid('The network name must be 1 to 32 bytes.')
      set.push(['SSID', patch.ssid])
    }
    if (patch.enabled !== undefined) set.push(['Enable', patch.enabled ? '1' : '0'])
    if (patch.hidden !== undefined) set.push(['SSIDAdvertisementEnabled', patch.hidden ? '0' : '1'])
    if (patch.channel !== undefined) {
      if (!Number.isInteger(patch.channel) || patch.channel < 0 || patch.channel > 177) throw invalid('No such channel.')
      set.push(['AutoChannelEnable', patch.channel ? '0' : '1'])
      if (patch.channel) set.push(['Channel', String(patch.channel)])
    }
    if (patch.password !== undefined) {
      if (!/^[\x20-\x7e]{8,63}$/.test(patch.password)) throw invalid('The Wi-Fi password must be 8 to 63 characters.')
      // The router takes the key only together with the security attributes of the mode in use.
      const modes: Record<string, string[]> = { WPA: ['WPA'], '11i': ['IEEE11i'], WPAand11i: ['WPA', 'IEEE11i'], WPA3: ['WPA3'], WPA3and11i: ['WPA3', 'IEEE11i'] }
      const prefixes = modes[found.w.beacontype ?? '']
      if (!prefixes || prefixes.some((p) => found.w[`${p.toLowerCase()}authenticationmode`]?.startsWith('EAP'))) {
        throw new RouterError('unsupported', 'This network has no password to change. Set up its security on the router page.')
      }
      set.push(['BeaconType', found.w.beacontype!])
      for (const attr of [...prefixes.flatMap((p) => [`${p}AuthenticationMode`, `${p}EncryptionModes`]), 'X_TP_GroupKeyUpdateInterval']) {
        const v = found.w[attr.toLowerCase()]
        if (v) set.push([attr, v])
      }
      set.push(['X_TP_PreSharedKey', patch.password])
    }
    if (!set.length) return
    await this.#acts([{ type: SET, oid: 'LAN_WLAN', stack: id, attrs: this.#attrs(set) }])
    const now = (await this.#wlans()).find((x) => x.stack === id)?.w
    const stuck = set.every(([k, v]) => {
      const got = now?.[k.toLowerCase()]
      return k === 'X_TP_PreSharedKey' && (!got || /^\*+$/.test(got)) ? true : got === v
    })
    if (!stuck) throw rejected()
  }

  /** A line break in a value would start another attribute. */
  #attrs(pairs: [string, string][]) {
    if (pairs.some(([, v]) => /[\r\n]/.test(v))) throw invalid('Line breaks are not allowed.')
    return pairs.map(([k, v]) => `${k}=${v}`)
  }

  async #dhcp() {
    const [cfgs = [], ifs = []] = await this.#acts([
      { type: GL, oid: 'LAN_HOST_CFG' },
      { type: GL, oid: 'LAN_IP_INTF', attrs: ['IPInterfaceIPAddress', 'IPInterfaceSubnetMask'] },
    ])
    const raw = cfgs[0]
    if (!raw) throw new RouterError('unsupported', 'The router did not report its DHCP settings.')
    const cfg = low(raw)
    const bridge = cfg.__stack!.split(',')[0]
    const nic = low(ifs.find((i) => i.__stack?.split(',')[0] === bridge) ?? {})
    return { raw, cfg, ip: nic.ipinterfaceipaddress ?? '', mask: nic.ipinterfacesubnetmask ?? '' }
  }

  async lan(): Promise<LanSettings> {
    const { cfg, ip, mask } = await this.#dhcp()
    const dns = (cfg.dnsservers ?? '').split(',').filter((d) => d && d !== '0.0.0.0' && d !== ip)
    return {
      routerIp: ip, subnet: mask, dhcpEnabled: cfg.dhcpserverenable === '1', rangeStart: cfg.minaddress ?? '', rangeEnd: cfg.maxaddress ?? '',
      leaseSec: num(cfg.dhcpleasetime), dnsAuto: dns.length === 0, dns,
    }
  }

  async setLan(patch: LanPatch) {
    const { cfg, ip, mask } = await this.#dhcp()
    if (cfg.dhcprelay === '1') throw new RouterError('unsupported', 'The router relays DHCP. Change it on its own page.')
    const change: Record<string, string> = {}
    if (patch.dhcpEnabled !== undefined) change.DHCPServerEnable = patch.dhcpEnabled ? '1' : '0'
    if (patch.rangeStart !== undefined) change.minAddress = patch.rangeStart
    if (patch.rangeEnd !== undefined) change.maxAddress = patch.rangeEnd
    if (patch.rangeStart !== undefined || patch.rangeEnd !== undefined) {
      const start = ipNum(patch.rangeStart ?? cfg.minaddress ?? ''), end = ipNum(patch.rangeEnd ?? cfg.maxaddress ?? '')
      const net = (n: number) => (n & ipNum(mask)) >>> 0
      if (start > end || net(start) !== net(ipNum(ip)) || net(end) !== net(ipNum(ip))) throw invalid('The address range must be inside the home network.')
    }
    if (patch.leaseSec !== undefined) {
      if (!Number.isInteger(patch.leaseSec) || patch.leaseSec < 60 || patch.leaseSec > 2880 * 60) throw invalid('The lease time must be 1 to 2880 minutes.')
      change.DHCPLeaseTime = String(patch.leaseSec)
    }
    if (patch.dnsAuto === true) change.DNSServers = '0.0.0.0,0.0.0.0'
    else if (patch.dns !== undefined) {
      if (patch.dns.length > 2) throw invalid('The router takes two DNS servers at most.')
      patch.dns.forEach(ipNum)
      change.DNSServers = [patch.dns[0] || '0.0.0.0', patch.dns[1] || '0.0.0.0'].join(',')
    }
    if (!Object.keys(change).length) return
    // The web page always writes the whole DHCP block, so send back what was reported with the changes on top.
    const whole = ['DHCPServerEnable', 'minAddress', 'maxAddress', 'IPRouters', 'DHCPLeaseTime', 'domainName', 'DNSServers', 'DHCPRelay', 'X_TP_DhcpRelayServer']
      .flatMap((k): [string, string][] => {
        const v = change[k] ?? cfg[k.toLowerCase()]
        return v === undefined ? [] : [[k, v]]
      })
    await this.#acts([{ type: SET, oid: 'LAN_HOST_CFG', stack: cfg.__stack, attrs: this.#attrs(whole) }])
    const now = (await this.#dhcp()).cfg
    if (Object.entries(change).some(([k, v]) => now[k.toLowerCase()] !== v)) throw rejected()
  }

  async forwards(): Promise<PortForward[]> {
    const out: PortForward[] = []
    let answered = false
    // A connection type the router lacks answers with an error, so each is asked on its own.
    for (const [kind, conn] of Object.entries(MAPPINGS)) {
      const list = await this.#acts([{ type: GL, oid: `${conn}_PORTMAPPING` }]).catch((e: RouterError) => { if (e.code !== 'rejected') throw e })
      if (!list) continue
      answered = true
      for (const m of list[0]!.map(low)) {
        const start = num(m.externalport)
        if (!start) continue
        out.push({
          id: `${kind}:${m.__stack}`, name: m.servicename ?? '', enabled: m.portmappingenabled === '1',
          protocol: m.portmappingprotocol === 'TCP' || m.portmappingprotocol === 'UDP' ? m.portmappingprotocol : 'TCP/UDP',
          externalStart: start, externalEnd: num(m.x_tp_externalportend) || start,
          internalIp: m.internalclient ?? '', internalPort: num(m.internalport) || start,
        })
      }
    }
    if (!answered) throw new RouterError('unsupported', 'The router did not report its port forwarding.')
    return out
  }

  async addForward(f: Omit<PortForward, 'id'>) {
    const port = (p: number) => Number.isInteger(p) && p > 0 && p < 65536
    if (!port(f.externalStart) || !port(f.externalEnd) || !port(f.internalPort) || f.externalEnd < f.externalStart) throw invalid('Ports must be 1 to 65535.')
    // A range keeps its numbers inside; only a single port can be moved.
    if (f.externalEnd > f.externalStart && f.internalPort !== f.externalStart) throw invalid('A port range must keep the same ports inside.')
    ipNum(f.internalIp)
    let wan: { kind: string; stack: string } | undefined
    for (const [kind, oid] of Object.entries(MAPPINGS)) {
      const list = await this.#acts([{ type: GL, oid, attrs: ['enable', 'connectionStatus'] }]).catch((e: RouterError) => { if (e.code !== 'rejected') throw e })
      const up = list?.[0]!.map(low).find((w) => w.enable !== '0' && w.connectionstatus === 'Connected')
      if (up) { wan = { kind, stack: up.__stack! }; break }
    }
    if (!wan) throw new RouterError('rejected', 'The router has no internet connection to forward from.')
    const internalEnd = f.internalPort + f.externalEnd - f.externalStart
    await this.#acts([{
      type: ADD, oid: `${MAPPINGS[wan.kind as keyof typeof MAPPINGS]}_PORTMAPPING`, pstack: wan.stack,
      attrs: this.#attrs([
        ['externalPort', String(f.externalStart)], ['X_TP_ExternalPortEnd', String(f.externalEnd)],
        ['internalPort', String(f.internalPort)], ['X_TP_InternalPortEnd', String(internalEnd)],
        ['portMappingProtocol', PROTOCOLS[f.protocol]], ['internalClient', f.internalIp], ['serviceName', f.name],
        ['portMappingEnabled', f.enabled ? '1' : '0'],
      ]),
    }])
    const there = (await this.forwards()).some((x) => x.externalStart === f.externalStart && x.internalIp === f.internalIp && x.protocol === f.protocol)
    if (!there) throw rejected()
  }

  async removeForward(id: string) {
    const [, kind, stack] = id.match(/^(ip|ppp):(\d+(?:,\d+){5})$/) ?? []
    if (!kind || !(await this.forwards()).some((f) => f.id === id)) throw invalid('No such port forward.')
    await this.#acts([{ type: DEL, oid: `${MAPPINGS[kind as keyof typeof MAPPINGS]}_PORTMAPPING`, stack }])
    if ((await this.forwards()).some((f) => f.id === id)) throw rejected()
  }

  async #upnp() {
    const [list = []] = await this.#acts([{ type: GET, oid: 'UPNP_CFG' }])
    const u = low(list[0] ?? {})
    return u.enable === undefined ? undefined : { value: u.enable, stack: u.__stack! }
  }

  async toggles(): Promise<Toggle[]> {
    const u = await this.#upnp().catch((e: RouterError) => { if (e.code !== 'rejected') throw e })
    return u ? [{ id: 'upnp', value: u.value, options: ['0', '1'] }] : []
  }

  async setToggle(id: string, value: string) {
    if (id !== 'upnp' || (value !== '0' && value !== '1')) throw invalid('No such setting.')
    const u = await this.#upnp()
    if (!u) throw new RouterError('unsupported', 'This router has no UPnP switch.')
    await this.#acts([{ type: SET, oid: 'UPNP_CFG', stack: u.stack, attrs: [`Enable=${value}`] }])
    if ((await this.#upnp())?.value !== value) throw rejected()
  }

  async line(): Promise<LineStats> {
    const [slots = []] = await this.#acts([{
      type: GL, oid: 'WAN_DSL_INTF_CFG',
      attrs: ['status', 'modulationType', 'upstreamCurrRate', 'downstreamCurrRate', 'upstreamMaxRate', 'downstreamMaxRate',
        'upstreamNoiseMargin', 'downstreamNoiseMargin', 'upstreamAttenuation', 'downstreamAttenuation'],
    }])
    const l = slots.find((s) => s.status && s.status !== 'Disabled') ?? {}
    return {
      kind: 'dsl', up: l.status === 'Up', mode: l.modulationType || undefined,
      upKbps: num(l.upstreamCurrRate), downKbps: num(l.downstreamCurrRate),
      maxUpKbps: num(l.upstreamMaxRate), maxDownKbps: num(l.downstreamMaxRate),
      snrUpDb: tenths(l.upstreamNoiseMargin), snrDownDb: tenths(l.downstreamNoiseMargin),
      attenuationUpDb: tenths(l.upstreamAttenuation), attenuationDownDb: tenths(l.downstreamAttenuation),
    }
  }

  async wan(): Promise<WanStatus> {
    const [list = []] = await this.#acts([{ type: GS, oid: 'WAN_IP_CONN', attrs: ['enable', 'externalIPAddress', 'defaultGateway', 'name', 'connectionStatus', 'DNSServers'] }])
    const on = list.filter((w) => w.enable !== '0')
    const w = on.find((x) => x.connectionStatus === 'Connected') ?? on[0]
    return {
      connected: w?.connectionStatus === 'Connected', type: w?.name, ip: w?.externalIPAddress, gateway: w?.defaultGateway,
      dns: w?.DNSServers?.split(',').filter((d) => d && d !== '0.0.0.0'),
    }
  }

  async reboot() {
    await this.#acts([{ type: OP, oid: 'ACT_REBOOT' }])
      .catch((e: RouterError) => { if (e.code !== 'unreachable') throw e }) // it can hang up while restarting
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: '/' }
  }
}

export const tplink: Family = {
  id: 'tplink',
  models: ['Archer VR400', 'Archer VR600', 'Archer VR900v', 'Archer VR1200v', 'Archer VR1600v', 'Archer VR2100v', 'Archer VR2800', 'TD-W9960', 'Archer C5 v4'],
  async detect({ text }, probe) {
    const model = text.match(/Archer VR\d+v?|TD-W99\d\d|Archer C5(?!\d)/)?.[0]
    if (!model) return null
    // Only the C5 is known to use the unencrypted sign-in; other pages with getParm speak a different one.
    const marker = model === 'Archer C5' ? /cgi\/getParm/ : /cgi\/getGDPRParm/
    if (marker.test(text)) return model
    return marker.test((await probe('/js/lib.js'))?.text ?? '') ? model : null
  },
  create: (http) => new TpLink(http),
}
