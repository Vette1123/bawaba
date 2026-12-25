import { createHash } from 'node:crypto'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type LineStats,
  type MobileInfo, type PortForward, type RouterInfo, type Sms, type Toggle, type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/** ZTE 4G/5G routers and MiFi: JSON "goform" API, GET /goform/goform_get_cmd_process and POST /goform/goform_set_cmd_process. */

const GET = '/goform/goform_get_cmd_process?isTest=false'
const SET = '/goform/goform_set_cmd_process'
type Data = Record<string, unknown>

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v))
const num = (v: unknown) => (str(v).trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const unb64 = (s: string) => (s ? Buffer.from(s, 'base64').toString('utf8') : undefined)
const hash = (alg: 'md5' | 'sha256', s: string) => createHash(alg).update(s).digest('hex')
const sha = (s: string) => hash('sha256', s).toUpperCase()
const list = (v: unknown) => str(v).split(';').filter(Boolean)
const rows = (v: unknown) => (Array.isArray(v) ? (v as Data[]) : [])

const PROTO: Record<string, PortForward['protocol']> = { 1: 'TCP', 2: 'UDP', 3: 'TCP/UDP', TCP: 'TCP', UDP: 'UDP', 'TCP&UDP': 'TCP/UDP' }
// 5G firmware and 4G firmware name the same choices differently.
const NET_5G: Record<string, string> = { auto: 'WL_AND_5G', '5G': 'Only_5G', '4G/5G': 'LTE_AND_5G', '4G': 'Only_LTE' }
const NET_4G: Record<string, string> = { auto: 'NETWORK_auto', '4G': 'Only_LTE', '3G': 'Only_WCDMA', '2G': 'Only_GSM' }

const WIFI = [
  'SSID1', 'AuthMode', 'HideSSID', 'WPAPSK1_encode', 'MAX_Access_num', 'NoForwarding', 'EncrypType', 'show_qrcode_flag', 'wifi_cur_state', 'RadioOff',
  'm_ssid_enable', 'm_SSID', 'm_AuthMode', 'm_HideSSID', 'm_WPAPSK1_encode', 'm_MAX_Access_num', 'm_NoForwarding', 'm_EncrypType',
  ...[1, 2].flatMap((c) => ['ssid', 'auth_mode', 'password_encode', 'switch_onoff', 'max_access_num'].map((f) => `wifi_chip${c}_ssid1_${f}`)),
]
const RULES = [...Array(10).keys()]
const ipv4 = (s: string) => s.split('.').reduce((a, b) => a * 256 + Number(b), 0)
/** A pool outside the router's own subnet leaves every device without an address. */
function checkRange(router: string, netmask: string, start: string, end: string) {
  const net = (s: string) => (ipv4(s) & ipv4(netmask)) >>> 0
  if (net(start) !== net(router) || net(end) !== net(router) || ipv4(start) > ipv4(end)) {
    throw new RouterError('invalid', 'The address range must be inside the router\'s own network, first address before last.')
  }
}

class ZteMf implements Driver {
  readonly family = 'zte-mf'
  #http: RouterHttp
  #creds: Credentials | undefined
  #signedInAt = 0

  constructor(http: RouterHttp) {
    this.#http = http
  }

  async #json(path: string, form?: Record<string, string>): Promise<Data> {
    const r = await this.#http.request(path, { form, headers: { Referer: `${this.#http.origin}/index.html`, 'X-Requested-With': 'XMLHttpRequest' } })
    try {
      // Some firmwares put raw control characters inside SMS strings.
      return JSON.parse(r.text.replace(/[\u0000-\u001f]/g, ' ')) as Data
    } catch {
      throw new RouterError('rejected', `The router answered with something unexpected (HTTP ${r.status}).`)
    }
  }

  #get(cmds: string[], extra = '') {
    return this.#json(`${GET}&multi_data=1&cmd=${encodeURIComponent(cmds.join(','))}${extra}`)
  }

  /** A signed-out router answers 200 with empty fields, so `loginfo` is read along with every request. */
  async #read(cmds: string[]): Promise<Data> {
    let d = await this.#get(['loginfo', ...cmds])
    if (str(d.loginfo).toLowerCase() === 'ok') return d
    if (!this.#creds) throw new RouterError('expired', 'The router session ended.')
    await this.#again()
    d = await this.#get(['loginfo', ...cmds])
    if (str(d.loginfo).toLowerCase() !== 'ok') throw new RouterError('expired', 'The router session ended.')
    return d
  }

  /** The anti-forgery value: hash(hash(firmware versions) + RD). MC888 and MC889 use SHA-256, the rest MD5. Old firmware has no RD. */
  async #ad(): Promise<Record<string, string>> {
    const v = await this.#get(['wa_inner_version', 'cr_version'])
    const rd = str((await this.#get(['RD'])).RD)
    if (!rd) return {}
    const h = /MC88[89]/i.test(str(v.wa_inner_version)) ? sha : (s: string) => hash('md5', s)
    return { AD: h(h(str(v.wa_inner_version) + str(v.cr_version)) + rd) }
  }

  async #set(goformId: string, fields: Record<string, string> = {}) {
    await this.#read([])
    const r = await this.#json(SET, { isTest: 'false', goformId, ...fields, ...(await this.#ad()) })
    if (!['success', '0'].includes(str(r.result))) throw new RouterError('rejected', 'The router refused the change.')
  }

  /** Some changes apply a moment after the router answers. */
  async #confirm(check: () => Promise<boolean>) {
    for (let i = 0; i < 5; i++) {
      if (await check()) return
      await new Promise((r) => setTimeout(r, 400))
    }
    throw new RouterError('rejected', 'The router did not keep the change.')
  }

  /** At most one automatic sign-in in two minutes, so someone on the router's own page is not thrown out over and over. */
  async #again() {
    if (Date.now() - this.#signedInAt < 120_000) throw new RouterError('session_busy', 'Someone else is signed in to the router. Bawaba will try again shortly.')
    try {
      await this.login(this.#creds!)
    } catch (e) {
      if ((e as RouterError).code === 'session_busy') this.#signedInAt = Date.now()
      throw e
    }
  }

  async login(c: Credentials) {
    const state = await this.#get(['psw_fail_num_str', 'login_lock_time'])
    const lockSec = () => Math.max(0, num(state.login_lock_time) ?? 0) || undefined
    if (str(state.psw_fail_num_str) === '0' && lockSec()) throw new RouterError('locked', 'Too many wrong passwords.', { seconds: lockSec() })
    // Newer firmware hands out a challenge (LD); older firmware has none and takes base64.
    const ld = str((await this.#get(['LD'])).LD).toUpperCase()
    const password = ld ? sha(sha(c.password) + ld) : b64(c.password)
    const multi = !!ld && !!c.username && c.username.toLowerCase() !== 'admin'
    const r = await this.#json(SET, {
      isTest: 'false',
      goformId: multi ? 'LOGIN_MULTI_USER' : 'LOGIN',
      ...(multi ? { user: c.username, ...(await this.#ad()) } : {}),
      password,
    })
    const result = str(r.result)
    if (result === '0' || result === '4') {
      this.#creds = { ...c, known: true }
      this.#signedInAt = Date.now()
      return
    }
    if (result === '2') throw new RouterError('session_busy', 'Someone else is signed in to the router.')
    const before = num(state.psw_fail_num_str)
    Object.assign(state, await this.#get(['psw_fail_num_str', 'login_lock_time']))
    const left = num(state.psw_fail_num_str)
    // An accepted password refused without counting a miss: the router is busy, and the saved password must survive.
    if (c.known && result !== '5' && before !== undefined && left !== undefined && left > 0 && left >= before) {
      throw new RouterError('session_busy', 'Someone else is signed in to the router.')
    }
    this.#creds = undefined
    if (result === '5' || left === 0) throw new RouterError('locked', 'Too many wrong passwords.', { seconds: lockSec() })
    throw new RouterError('bad_credentials', 'Wrong password.', left === undefined ? {} : { attemptsLeft: left })
  }

  async logout() {
    this.#creds = undefined
    await this.#json(SET, { isTest: 'false', goformId: 'LOGOUT', ...(await this.#ad()) }).catch(() => {})
    this.#http.cookies.clear()
  }

  async info(): Promise<RouterInfo> {
    const d = await this.#read(['wa_inner_version', 'hardware_version', 'mac_address'])
    const firmware = str(d.wa_inner_version)
    return {
      vendor: 'ZTE',
      model: modelOf(firmware) ?? '4G/5G router',
      firmware: firmware || undefined,
      hardware: str(d.hardware_version) || undefined,
      mac: str(d.mac_address) ? normMac(str(d.mac_address)) : undefined,
    }
  }

  async devices(): Promise<Device[]> {
    // No setBlocked and `blocked` always false: no public source says which ACL_mode or macFilteringMode value
    // means "block these" and which "admit only these", and a wrong guess cuts off everyone.
    const d = await this.#read(['station_list', 'lan_station_list'])
    const found = new Map<string, Device>()
    for (const [key, band] of [['station_list', 'unknown'], ['lan_station_list', 'lan']] as const) {
      for (const s of rows(d[key])) {
        const mac = normMac(str(s.mac_addr))
        const name = str(s.hostname)
        found.set(mac, { mac, ip: str(s.ip_addr), hostname: name === '--' ? '' : name, band, online: true, blocked: false })
      }
    }
    return [...found.values()]
  }

  async line(): Promise<LineStats> {
    const d = await this.#read([
      'network_type', 'network_provider', 'signalbar', 'ppp_status', 'wan_active_band', 'nr5g_action_band', 'wan_lte_ca',
      'lte_rsrp', 'lte_rsrq', 'lte_snr', 'Z5g_rsrp', 'Z5g_SINR',
    ])
    const type = str(d.network_type)
    const nr = /ENDC|NSA|^SA$|5G/i.test(type)
    const mode = nr ? '5G' : /LTE|4G/i.test(type) ? (/activ/i.test(str(d.wan_lte_ca)) && !/deactiv/i.test(str(d.wan_lte_ca)) ? '4G+' : '4G')
      : /WCDMA|HS|UMTS|DC-|3G/i.test(type) ? '3G' : /GSM|EDGE|GPRS|2G/i.test(type) ? '2G' : undefined
    const lte = str(d.wan_active_band).match(/(?:BAND\s*|^B)(\d+)/i)?.[1]
    const n = nr ? str(d.nr5g_action_band).match(/n\d+/i)?.[0] : undefined
    const sa = /^SA$/i.test(type)
    return {
      kind: 'cellular',
      up: connected(d.ppp_status),
      mode,
      operator: str(d.network_provider) || undefined,
      band: [sa ? undefined : lte && `B${lte}`, n].filter(Boolean).join('+') || undefined,
      rsrpDbm: num(sa ? d.Z5g_rsrp : d.lte_rsrp) ?? num(d.Z5g_rsrp),
      rsrqDb: num(d.lte_rsrq),
      sinrDb: num(sa ? d.Z5g_SINR : d.lte_snr) ?? num(d.Z5g_SINR),
      bars: num(d.signalbar),
    }
  }

  async wan(): Promise<WanStatus> {
    const d = await this.#read(['ppp_status', 'wan_ipaddr', 'dns_mode', 'prefer_dns_manual', 'standby_dns_manual', 'realtime_time', 'realtime_rx_bytes', 'realtime_tx_bytes'])
    const dns = str(d.dns_mode) === 'manual' ? [str(d.prefer_dns_manual), str(d.standby_dns_manual)].filter(Boolean) : []
    return {
      connected: connected(d.ppp_status),
      ip: str(d.wan_ipaddr) || undefined,
      dns: dns.length ? dns : undefined,
      uptimeSec: num(d.realtime_time),
      rxBytes: num(d.realtime_rx_bytes),
      txBytes: num(d.realtime_tx_bytes),
    }
  }

  async mobile(): Promise<MobileInfo> {
    const d = await this.#read(['modem_main_state', 'simcard_roam', 'monthly_rx_bytes', 'monthly_tx_bytes', 'net_select', 'Z5g_rsrp', 'wa_inner_version'])
    const state = str(d.modem_main_state)
    const table = netTable(d)
    const current = str(d.net_select)
    return {
      sim: /waitpin/i.test(state) ? 'pin' : /puk/i.test(state) ? 'puk' : /undetected|no_?sim|sim_destroy/i.test(state) ? 'missing' : state ? 'ok' : undefined,
      roaming: str(d.simcard_roam) ? str(d.simcard_roam).toLowerCase() !== 'home' : undefined,
      monthRxBytes: num(d.monthly_rx_bytes),
      monthTxBytes: num(d.monthly_tx_bytes),
      network: current ? Object.keys(table).find((k) => table[k] === current) ?? current : undefined,
      networkOptions: current ? Object.keys(table) : undefined,
    }
  }

  async setNetwork(network: string) {
    const d = await this.#read(['net_select', 'Z5g_rsrp', 'wa_inner_version'])
    if (!str(d.net_select)) throw new RouterError('unsupported', 'This router does not offer a network choice.')
    const value = netTable(d)[network]
    if (!value) throw new RouterError('invalid', 'Unknown network choice.')
    await this.#set('SET_BEARER_PREFERENCE', { BearerPreference: value })
    await this.#confirm(async () => str((await this.#read(['net_select'])).net_select) === value)
  }

  async messages(): Promise<Sms[]> {
    await this.#read([])
    // Reading the list leaves the unread marks alone.
    const d = await this.#json(`${GET}&cmd=sms_data_total&page=0&data_per_page=500&mem_store=1&tags=10&order_by=order+by+id+desc`)
    return rows(d.messages)
      .filter((m) => ['0', '1'].includes(str(m.tag)))
      .map((m) => ({
        id: str(m.id),
        from: str(m.number),
        text: Buffer.from(str(m.content), 'hex').swap16().toString('utf16le'),
        at: smsTime(str(m.date)),
        unread: str(m.tag) === '1',
      }))
      .sort((a, b) => b.at - a.at)
  }

  async wifi(): Promise<WifiNetwork[]> {
    const d = await this.#read(WIFI)
    if (str(d.wifi_chip1_ssid1_ssid)) {
      return [1, 2].filter((c) => str(d[`wifi_chip${c}_ssid1_ssid`])).map((c) => {
        const f = (k: string) => str(d[`wifi_chip${c}_ssid1_${k}`])
        return {
          id: `chip${c}`, band: c === 1 ? '2.4' : '5', ssid: f('ssid'), enabled: f('switch_onoff') !== '0',
          security: f('auth_mode') || undefined, password: unb64(f('password_encode')), maxClients: num(f('max_access_num')),
        }
      })
    }
    if (!str(d.SSID1)) throw new RouterError('unsupported', 'This router does not report its Wi-Fi.')
    const on = str(d.RadioOff || d.wifi_cur_state) !== '0'
    const net = (p: '' | 'm_', ssid: string, enabled: boolean): WifiNetwork => ({
      id: p ? 'guest' : 'main',
      band: '2.4',
      ssid,
      enabled,
      guest: !!p,
      hidden: str(d[`${p}HideSSID`]) === '1',
      security: str(d[`${p}AuthMode`]) || undefined,
      password: unb64(str(d[`${p}WPAPSK1_encode`])),
      maxClients: num(d[`${p}MAX_Access_num`]),
    })
    const out = [net('', str(d.SSID1), on)]
    if (str(d.m_SSID)) out.push(net('m_', str(d.m_SSID), on && str(d.m_ssid_enable) === '1'))
    return out
  }

  async setWifi(id: string, patch: WifiPatch) {
    const d = await this.#read(WIFI)
    // Only the classic form with a base64 passphrase has a known write; the per-chip firmware does not.
    if (id.startsWith('chip') || !str(d.SSID1)) throw new RouterError('unsupported', 'Change this Wi-Fi on the router page.')
    const current = (await this.wifi()).find((n) => n.id === id)
    if (!current) throw new RouterError('invalid', 'No such Wi-Fi network.')
    const extra = Object.keys(patch).filter((k) => !['ssid', 'password', 'hidden', 'enabled', 'maxClients'].includes(k))
    if (extra.length) throw new RouterError('unsupported', `This router cannot change: ${extra.join(', ')}.`)
    const guest = id === 'guest'
    const p = guest ? 'm_' : ''

    if (patch.ssid !== undefined || patch.password !== undefined || patch.hidden !== undefined || patch.maxClients !== undefined) {
      const auth = str(d[`${p}AuthMode`])
      const open = auth === 'OPEN'
      const known = ({ TKIP: '0', AES: '1', CCMP: '1', TKIPCCMP: '2', TKIPAES: '2' } as Record<string, string>)[str(d[`${p}EncrypType`])]
      // The form is sent whole: a field the router left blank, or an unknown cipher, would be overwritten.
      if ((!open && !known) || [`${p}HideSSID`, `${p}MAX_Access_num`, `${p}NoForwarding`].some((k) => !str(d[k]))) {
        throw new RouterError('unsupported', 'Change this Wi-Fi on the router page.')
      }
      const cipher = known ?? '1'
      // The form is sent whole, so without the stored passphrase it would be wiped.
      const pass = patch.password ?? unb64(str(d[`${p}WPAPSK1_encode`]))
      if (/WEP|SHARED/i.test(auth) || !auth || (!open && !pass)) throw new RouterError('unsupported', 'Change this Wi-Fi on the router page.')
      const ssid = patch.ssid ?? current.ssid
      const hidden = patch.hidden === undefined ? str(d[`${p}HideSSID`]) : patch.hidden ? '1' : '0'
      const max = str(patch.maxClients ?? d[`${p}MAX_Access_num`])
      await this.#set(guest ? 'SET_WIFI_SSID2_SETTINGS' : 'SET_WIFI_SSID1_SETTINGS', guest
        ? {
            m_SSID: ssid, m_HideSSID: hidden, m_MAX_Access_num: max, m_AuthMode: auth, m_NoForwarding: str(d.m_NoForwarding),
            m_EncrypType: open ? 'NONE' : str(d.m_EncrypType), ...(open ? {} : { cipher, m_WPAPSK1: b64(pass!) }),
          }
        : {
            ssid, broadcastSsidEnabled: hidden, MAX_Access_num: max, security_mode: auth, cipher, NoForwarding: str(d.NoForwarding),
            ...(str(d.show_qrcode_flag) ? { show_qrcode_flag: str(d.show_qrcode_flag) } : {}), security_shared_mode: open ? 'NONE' : cipher, ...(open ? {} : { passphrase: b64(pass!) }),
          })
    }
    if (patch.enabled !== undefined) {
      const v = patch.enabled ? '1' : '0'
      // The other switch goes back as it is: changing the guest network must not turn the radio on.
      const radio = str(d.RadioOff || d.wifi_cur_state)
      if (guest && !radio) throw new RouterError('unsupported', 'Change this Wi-Fi on the router page.')
      await this.#set('SET_WIFI_INFO', guest
        ? { wifiEnabled: radio === '0' ? '0' : '1', m_ssid_enable: v }
        : { wifiEnabled: v, ...(str(d.m_ssid_enable) ? { m_ssid_enable: str(d.m_ssid_enable) } : {}) })
    }
    await this.#confirm(async () => {
      const now = (await this.wifi()).find((n) => n.id === id)
      return !!now && Object.entries(patch).every(([k, v]) => now[k as keyof WifiNetwork] === v)
    })
  }

  async lan(): Promise<LanSettings> {
    const d = await this.#read(['lan_ipaddr', 'lan_netmask', 'dhcpEnabled', 'dhcpStart', 'dhcpEnd', 'dhcpLease_hour'])
    if (!str(d.lan_ipaddr) || !str(d.dhcpEnabled)) throw new RouterError('unsupported', 'This router does not report its LAN settings.')
    const hours = parseInt(str(d.dhcpLease_hour), 10)
    return {
      routerIp: str(d.lan_ipaddr),
      subnet: str(d.lan_netmask),
      dhcpEnabled: str(d.dhcpEnabled) === '1',
      rangeStart: str(d.dhcpStart),
      rangeEnd: str(d.dhcpEnd),
      leaseSec: Number.isFinite(hours) ? hours * 3600 : undefined,
      dnsAuto: true,
      dns: [],
    }
  }

  async setLan(patch: LanPatch) {
    if (patch.dnsAuto === false || patch.dns?.length) throw new RouterError('unsupported', 'This router cannot hand out another DNS server.')
    const now = await this.lan()
    const next = { ...now, ...patch }
    if (!now.subnet || (next.dhcpEnabled && (!next.rangeStart || !next.rangeEnd))) throw new RouterError('unsupported', 'This router does not report its LAN settings.')
    if (next.dhcpEnabled) checkRange(now.routerIp, now.subnet, next.rangeStart, next.rangeEnd)
    const hours = next.leaseSec === undefined ? undefined : Math.max(1, Math.round(next.leaseSec / 3600))
    if (next.dhcpEnabled && hours === undefined) throw new RouterError('unsupported', 'This router does not report its DHCP lease.')
    await this.#set('DHCP_SETTING', {
      lanIp: now.routerIp,
      lanNetmask: now.subnet,
      lanDhcpType: next.dhcpEnabled ? 'SERVER' : 'DISABLE',
      ...(next.dhcpEnabled ? { dhcpStart: next.rangeStart, dhcpEnd: next.rangeEnd, dhcpLease: String(hours) } : {}),
      dhcp_reboot_flag: '1',
    })
    await this.#confirm(async () => {
      const got = await this.lan()
      return got.dhcpEnabled === next.dhcpEnabled &&
        (!next.dhcpEnabled || (got.rangeStart === next.rangeStart && got.rangeEnd === next.rangeEnd && got.leaseSec === hours! * 3600))
    })
  }

  /** Two tables: "port map" (one port, may change number) and "port forward" (a range, same numbers inside). */
  #rules() {
    return this.#read(['PortMapEnable', 'PortForwardEnable', ...RULES.flatMap((i) => [`PortMapRules_${i}`, `PortForwardRules_${i}`])])
  }

  async forwards(): Promise<PortForward[]> {
    const d = await this.#rules()
    if (!str(d.PortMapEnable) && !str(d.PortForwardEnable)) throw new RouterError('unsupported', 'This router does not report port forwarding.')
    const out: PortForward[] = []
    for (const i of RULES) {
      for (const kind of ['map', 'fwd'] as const) {
        const raw = str(d[`${kind === 'map' ? 'PortMapRules' : 'PortForwardRules'}_${i}`])
        if (!raw) continue
        const [ip = '', a, b, proto = '', name = ''] = raw.split(',')
        const start = Number(a)
        out.push({
          id: `${kind}:${i}`, name, internalIp: ip, protocol: PROTO[proto] ?? 'TCP/UDP',
          enabled: str(d[kind === 'map' ? 'PortMapEnable' : 'PortForwardEnable']) === '1',
          externalStart: start, externalEnd: kind === 'map' ? start : Number(b), internalPort: kind === 'map' ? Number(b) : start,
        })
      }
    }
    return out
  }

  async addForward(f: Omit<PortForward, 'id'>) {
    const d = await this.#rules()
    const have = await this.forwards()
    const map = f.externalStart === f.externalEnd && str(d.PortMapEnable) !== ''
    if (!map && (f.internalPort !== f.externalStart || !str(d.PortForwardEnable))) {
      throw new RouterError('unsupported', 'This router cannot change the port number for that rule.')
    }
    const kind = map ? 'map' : 'fwd'
    const off = str(d[map ? 'PortMapEnable' : 'PortForwardEnable']) !== '1'
    if (!f.enabled) throw new RouterError('unsupported', 'This router cannot store a switched-off rule.')
    // The switch covers the whole table: turning it on would also revive old rules.
    if (off && have.some((r) => r.id.startsWith(kind))) throw new RouterError('unsupported', 'Port forwarding is switched off. Turn it on from the router page.')
    if (have.filter((r) => r.id.startsWith(kind)).length >= RULES.length) throw new RouterError('limit_reached', 'The router holds 10 rules at most.')
    const comment = f.name.replace(/[,;&]/g, ' ')
    const protocol = f.protocol === 'TCP/UDP' ? 'TCP&UDP' : f.protocol
    if (map) {
      await this.#set('ADD_PORT_MAP', { portMapEnabled: '1', fromPort: String(f.externalStart), ip_address: f.internalIp, toPort: String(f.internalPort), protocol, comment })
    } else {
      if (off) await this.#set('VIRTUAL_SERVER', { PortForwardEnable: '1' })
      await this.#set('FW_FORWARD_ADD', { ipAddress: f.internalIp, portStart: String(f.externalStart), portEnd: String(f.externalEnd), protocol, comment })
    }
    await this.#confirm(async () => (await this.forwards()).some((r) =>
      r.id.startsWith(kind) && r.enabled && r.internalIp === f.internalIp && r.externalStart === f.externalStart &&
      r.externalEnd === f.externalEnd && r.internalPort === f.internalPort && r.protocol === f.protocol))
  }

  async removeForward(id: string) {
    const [kind, index] = id.split(':')
    const old = (await this.forwards()).find((r) => r.id === id)
    if (!old) throw new RouterError('invalid', 'No such rule.')
    await this.#set(kind === 'map' ? 'DEL_PORT_MAP' : 'FW_FORWARD_DEL', { delete_id: `${index};` })
    // The router may renumber what is left, so look for the rule itself.
    const same = (r: PortForward) => JSON.stringify({ ...r, id: '' }) === JSON.stringify({ ...old, id: '' })
    await this.#confirm(async () => !(await this.forwards()).some((r) => r.id.startsWith(kind!) && same(r)))
  }

  async toggles(): Promise<Toggle[]> {
    const d = await this.#read(['upnpEnabled', 'ppp_status'])
    const out: Toggle[] = []
    if (str(d.upnpEnabled)) out.push({ id: 'upnp', value: str(d.upnpEnabled) === '1' ? '1' : '0', options: ['0', '1'] })
    if (str(d.ppp_status)) out.push({ id: 'mobile_data', value: connected(d.ppp_status) ? '1' : '0', options: ['0', '1'] })
    return out
  }

  async setToggle(id: string, value: string) {
    const t = (await this.toggles()).find((x) => x.id === id)
    if (!t) throw new RouterError('unsupported', 'This router does not offer that setting.')
    if (!t.options.includes(value)) throw new RouterError('invalid', 'Unknown value.')
    if (id === 'upnp') await this.#set('UPNP_SETTING', { upnp_setting_option: value })
    else await this.#set(value === '1' ? 'CONNECT_NETWORK' : 'DISCONNECT_NETWORK', { notCallback: 'true' })
    await this.#confirm(async () => (await this.toggles()).find((x) => x.id === id)?.value === value)
  }

  async reboot() {
    await this.#set('REBOOT_DEVICE')
  }

  native() {
    return { cookie: this.#http.cookieHeader(), path: '/index.html' }
  }
}

const connected = (v: unknown) => /connected/i.test(str(v)) && !/disconnect/i.test(str(v))

const netTable = (d: Data) =>
  str(d.Z5g_rsrp) || /5G/.test(str(d.net_select)) || /MC\d/i.test(str(d.wa_inner_version)) ? NET_5G : NET_4G

/** "26,12,25,09,30,00,+2": local time and the offset in hours. */
function smsTime(s: string) {
  const [y, mo, d, h, mi, sec, tz] = s.split(/[,;]/).map(Number)
  return y === undefined || !mo ? 0 : Date.UTC(2000 + y, mo - 1, d, h, mi, sec) - (tz || 0) * 3_600_000
}

/** "BD_VDFEGMF286RV1.0.0B05" holds the model; a trailing "V1" is the version, not part of the name. */
const modelOf = (version: string) => version.match(/M[FC]\d{2,3}(?:(?!V\d)[A-Z])?/i)?.[0].toUpperCase()

export const zteMf: Family = {
  id: 'zte-mf',
  models: ['MF293N', 'MF296R', 'MF286', 'MF286R', 'MF283', 'MF283U', 'MF253', 'MF927U', 'MF920U', 'MF79U', 'MC801', 'MC801A', 'MC888', 'MC889'],
  async detect(landing, probe) {
    if (/ZXHN|Frm_Username/.test(landing.text)) return null
    // Readable without signing in; the DSL gateways have no goform API.
    const r = await probe(`${GET}&cmd=wa_inner_version`)
    if (r?.status !== 200) return null
    let version: string
    try {
      version = str((JSON.parse(r.text) as Data).wa_inner_version)
    } catch {
      return null
    }
    const model = modelOf(version)
    if (model) return model
    // Other makers reuse this web server, so an unfamiliar version must come with the ZTE name.
    return version && /ZTE/i.test(`${version} ${landing.text}`) ? 'ZTE 4G/5G' : null
  },
  create: (http) => new ZteMf(http),
}
