import { createHash } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type PortForward,
  type RouterInfo, type Toggle, type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * Tenda AC/F/N routers: POST /login/Auth with the password's MD5, then JSON and form posts under /goform/.
 * Paths and fields are the ones the router's own pages use (AC15 web root).
 */
type Obj = Record<string, unknown>

const PROTOCOL = { 'TCP/UDP': '0', TCP: '1', UDP: '2' } as const
const WAN_TYPES = ['DHCP', 'Static IP', 'PPPoE', 'PPTP', 'L2TP', 'PPPoE']
const SECURITY = ['none', 'wpapsk', 'wpa2psk', 'wpawpa2psk']
const LAN_FIELDS = ['lanIp', 'lanMask', 'dhcpEn', 'startIp', 'endIp', 'leaseTime', 'lanDnsAuto', 'lanDns1', 'lanDns2']
const WIFI_FIELDS = ['wrlEn', 'wrlEn_5g', 'security', 'security_5g', 'ssid', 'ssid_5g', 'hideSsid', 'hideSsid_5g', 'wrlPwd', 'wrlPwd_5g']

const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {})
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : [])
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '')
const num = (v: unknown) => (/^\d+$/.test(str(v)) ? Number(str(v)) : undefined)
const mac = (v: unknown) => (/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(str(v)) ? normMac(str(v)) : undefined)

export class Tenda implements Driver {
  readonly family = 'tenda'
  http: RouterHttp
  #creds: Credentials | null = null
  #again = new SignInAgain()

  constructor(http: RouterHttp) {
    this.http = http
  }

  async login(c: Credentials) {
    this.#creds = null
    this.http.cookies.clear()
    const r = await this.http.request('/login/Auth', {
      form: { username: c.username || 'admin', password: createHash('md5').update(c.password).digest('hex') },
    })
    // A refusal is "1" or a bounce back to the sign-in page; only a protected read proves the session.
    if (r.text.trim() === '1' || !(await this.#read('goform/GetRouterStatus'))) {
      throw new RouterError('bad_credentials', 'Wrong password.')
    }
    this.#creds = c
  }

  async logout() {
    if (this.#creds) await this.http.request('goform/exit').catch(() => {})
    this.#creds = null
    this.http.cookies.clear()
  }

  /** null when the router answered with its sign-in page instead of data. */
  async #read(path: string): Promise<unknown> {
    const r = await this.http.request(path)
    if (r.status !== 200) return null
    try {
      return JSON.parse(r.text)
    } catch {
      return null
    }
  }

  async #call(path: string, form?: Record<string, string> | string): Promise<unknown> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in.')
    for (let again = false; ; again = true) {
      let out: unknown = null
      if (form === undefined) out = await this.#read(path)
      else {
        const r = await this.http.request(path, { method: 'POST', form })
        const page = /<!DOCTYPE|<html/i.test(r.text)
        // Only a bounce to sign-in proves the post was not taken. Anything else may have been, so it is not sent again.
        const bounced = [301, 302, 303, 401, 403].includes(r.status) || (page && /login/i.test(r.text))
        if (!bounced) {
          if (r.status !== 200 || page) throw new RouterError('rejected', 'The router did not confirm the change.', { status: r.status })
          try { out = JSON.parse(r.text) } catch { out = {} }
        }
      }
      if (out !== null) return out
      if (again) throw new RouterError('expired', 'The router ended the session.')
      await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
    }
  }

  async #write(path: string, form: Record<string, string>) {
    const code = str(obj(await this.#call(path, form)).errCode)
    if (code && code !== '0') throw new RouterError('rejected', 'The router refused the change.', { errCode: code })
  }

  async info(): Promise<RouterInfo> {
    const s = obj(await this.#call('goform/GetSystemStatus'))
    const r = obj(await this.#call('goform/GetRouterStatus'))
    return {
      vendor: 'Tenda',
      model: str(r.deviceName) || 'Tenda router',
      firmware: str(s.adv_firm_ver) || undefined,
      hardware: str(s.adv_hard_ver) || undefined,
      mac: mac(r.lanMAC),
      uptimeSec: num(s.adv_run_time),
    }
  }

  async wan(): Promise<WanStatus> {
    const w = list(obj(await this.#call('goform/GetSystemStatus')).wanInfo)[0] ?? {}
    const dns = [str(w.adv_dns1), str(w.adv_dns2)].filter(Boolean)
    return {
      connected: str(w.adv_connect_status) === '3',
      type: WAN_TYPES[num(w.adv_connect_type) ?? -1],
      ip: str(w.adv_ip) || undefined,
      gateway: str(w.adv_gateway) || undefined,
      dns: dns.length ? dns : undefined,
      uptimeSec: num(w.adv_connect_time),
    }
  }

  async #online() {
    const [head = {}, ...rows] = list(await this.#call('goform/getOnlineList'))
    return { head, rows }
  }

  async #blacklist() {
    return list(await this.#call('goform/getBlackRuleList'))
  }

  async devices(): Promise<Device[]> {
    const { head, rows } = await this.#online()
    // Under an allow list the same request may hold the allowed devices, so it says nothing about who is blocked.
    const black = new Map((str(head.macFilterType) === 'black' ? await this.#blacklist() : []).flatMap((b) => (mac(b.deviceId) ? [[mac(b.deviceId)!, b] as const] : [])))
    const out = new Map<string, Device>()
    for (const d of rows) {
      const m = mac(d.deviceId)
      if (!m) continue
      out.set(m, {
        mac: m, ip: str(d.ip), hostname: str(d.devName), online: true, blocked: black.has(m) || str(d.black) === '1',
        band: ({ '0': 'lan', '1': '2.4', '2': '5' } as const)[str(d.line) as '0'] ?? 'unknown',
      })
    }
    for (const [m, b] of black) {
      if (!out.has(m)) out.set(m, { mac: m, ip: '', hostname: str(b.devName), online: false, blocked: true, band: 'unknown' })
    }
    return [...out.values()]
  }

  async setBlocked(target: string, blocked: boolean) {
    const want = normMac(target)
    const has = async () => (await this.#blacklist()).find((b) => mac(b.deviceId) === want)
    const entry = await has()
    if (!!entry === blocked) return
    const { head } = await this.#online()
    // In allow-list mode the router's page offers no block button, and removing an entry could cut that device off.
    if (str(head.macFilterType) !== 'black') throw new RouterError('unsupported', 'The router filters by an allow list, so it cannot block single devices.')
    if (blocked) {
      if (mac(head.localhostMac) === want) throw new RouterError('invalid', 'That is the device you are using.')
      await this.#write('goform/setBlackRule', { mac: want.toLowerCase() })
    } else await this.#write('goform/delBlackRule', { mac: str(entry!.deviceId) })
    if (!!(await has()) !== blocked) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  async #wifiRaw() {
    return obj(await this.#call('goform/WifiBasicGet'))
  }

  async wifi(): Promise<WifiNetwork[]> {
    const w = await this.#wifiRaw()
    return ([['', '2.4'], ['_5g', '5']] as const).filter(([s]) => w[`ssid${s}`] !== undefined).map(([s, band]) => {
      const password = str(w[`wrlPwd${s}`])
      return {
        id: band, band, ssid: str(w[`ssid${s}`]), enabled: str(w[`wrlEn${s}`]) === '1', hidden: str(w[`hideSsid${s}`]) === '1',
        password: password && !/^\*+$/.test(password) ? password : undefined,
        security: str(w[`security${s}`]), securityOptions: SECURITY,
      }
    })
  }

  async setWifi(id: string, patch: WifiPatch) {
    const w = await this.#wifiRaw()
    const s = id === '5' ? '_5g' : ''
    if ((id !== '2.4' && id !== '5') || w[`ssid${s}`] === undefined) throw new RouterError('invalid', 'No such network.')
    const changes: Record<string, string> = {}
    if (patch.ssid !== undefined && (!patch.ssid || Buffer.byteLength(patch.ssid) > 32)) throw new RouterError('invalid', 'The network name must be 1 to 32 bytes.')
    if (patch.password !== undefined && !/^[\x20-\x7e]{8,63}$/.test(patch.password)) throw new RouterError('invalid', 'The Wi-Fi password must be 8 to 63 characters.')
    if (patch.ssid !== undefined) changes[`ssid${s}`] = patch.ssid
    if (patch.password !== undefined) changes[`wrlPwd${s}`] = patch.password
    if (patch.security !== undefined) {
      if (!SECURITY.includes(patch.security)) throw new RouterError('invalid', 'Unknown security mode.')
      changes[`security${s}`] = patch.security
    }
    if (patch.enabled !== undefined) changes[`wrlEn${s}`] = patch.enabled ? '1' : '0'
    if (patch.hidden !== undefined) changes[`hideSsid${s}`] = patch.hidden ? '1' : '0'
    // The page always posts both radios together, so the untouched values go back as reported.
    const form = Object.fromEntries(WIFI_FIELDS.filter((k) => w[k] !== undefined).map((k) => [k, changes[k] ?? String(w[k])]))
    // Both radios are posted, so a password the router withholds would be saved as blank or as its stars.
    for (const b of ['', '_5g']) {
      if (form[`ssid${b}`] === undefined) continue
      const key = form[`wrlPwd${b}`]
      if (form[`security${b}`] === undefined || (form[`security${b}`] !== 'none' && (!key || /^\*+$/.test(key)))) {
        throw new RouterError('unsupported', 'The router did not report the Wi-Fi password, so changing this here could erase it.')
      }
    }
    await this.#write('goform/WifiBasicSet', form)
    const after = await this.#wifiRaw()
    if (Object.entries(changes).some(([k, v]) => String(after[k]) !== v)) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  async #lanRaw() {
    return obj(await this.#call('goform/AdvGetLanIp'))
  }

  async lan(): Promise<LanSettings> {
    const l = await this.#lanRaw()
    return {
      routerIp: str(l.lanIp), subnet: str(l.lanMask), dhcpEnabled: str(l.dhcpEn) === '1',
      rangeStart: str(l.startIp), rangeEnd: str(l.endIp), leaseSec: num(l.leaseTime),
      dnsAuto: str(l.lanDnsAuto) !== '0', dns: [str(l.lanDns1), str(l.lanDns2)].filter((d) => d && d !== '0.0.0.0'),
    }
  }

  async setLan(patch: LanPatch) {
    const l = await this.#lanRaw()
    const changes: Record<string, string> = {}
    if (patch.dhcpEnabled !== undefined) changes.dhcpEn = patch.dhcpEnabled ? '1' : '0'
    if (patch.rangeStart !== undefined) changes.startIp = patch.rangeStart
    if (patch.rangeEnd !== undefined) changes.endIp = patch.rangeEnd
    if (patch.leaseSec !== undefined) changes.leaseTime = String(patch.leaseSec)
    if (patch.dnsAuto !== undefined) changes.lanDnsAuto = patch.dnsAuto ? '1' : '0'
    if (patch.dns !== undefined) {
      changes.lanDns1 = patch.dns[0] ?? ''
      changes.lanDns2 = patch.dns[1] ?? ''
    }
    if (LAN_FIELDS.slice(0, 7).some((k) => !str(l[k]))) throw new RouterError('unsupported', 'The router did not report all its network settings.')
    const n = (v: string) => {
      if (!/^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(v)) throw new RouterError('invalid', 'Not an IP address.')
      return v.split('.').reduce((a, x) => a * 256 + Number(x), 0)
    }
    for (const d of patch.dns ?? []) if (d) n(d)
    if (patch.rangeStart !== undefined || patch.rangeEnd !== undefined) {
      const mask = n(str(l.lanMask)), net = (v: number) => (v & mask) >>> 0
      const start = n(changes.startIp ?? str(l.startIp)), end = n(changes.endIp ?? str(l.endIp))
      if (start > end || net(start) !== net(n(str(l.lanIp))) || net(end) !== net(start)) throw new RouterError('invalid', 'The address range must be inside the home network.')
    }
    const form = Object.fromEntries(LAN_FIELDS.filter((k) => changes[k] !== undefined || l[k] !== undefined).map((k) => [k, changes[k] ?? str(l[k])]))
    await this.#write('goform/AdvSetLanip', form)
    const after = await this.#lanRaw()
    const same = (k: string, v: string) => str(after[k]) === v || (v === '' && str(after[k]) === '0.0.0.0')
    if (!Object.entries(changes).every(([k, v]) => same(k, v))) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  async #rules() {
    const v = obj(await this.#call('goform/GetVirtualServerCfg'))
    // The whole list is written back, so a row read wrongly would be lost or blanked.
    const rows = Array.isArray(v.virtualList) ? list(v.virtualList).map((r) => [str(r.ip), str(r.inPort), str(r.outPort), str(r.protocol)]) : null
    if (!rows || rows.some((r) => r.includes(''))) throw new RouterError('unsupported', 'The router did not report its port forwarding.')
    return rows.map((r) => r.join(','))
  }

  async forwards(): Promise<PortForward[]> {
    return (await this.#rules()).map((rule) => {
      const [internalIp = '', inPort, outPort, p] = rule.split(',')
      return {
        id: rule, name: '', enabled: true, protocol: p === '1' ? 'TCP' : p === '2' ? 'UDP' : 'TCP/UDP',
        externalStart: Number(outPort), externalEnd: Number(outPort), internalIp, internalPort: Number(inPort),
      }
    })
  }

  /** The router takes the whole list back as one field. */
  async #saveRules(rules: string[]) {
    await this.#write('goform/SetVirtualServerCfg', { list: rules.join('~') })
    const after = await this.#rules()
    if (after.length !== rules.length || !rules.every((r) => after.includes(r))) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  async addForward(f: Omit<PortForward, 'id'>) {
    if (f.externalStart !== f.externalEnd) throw new RouterError('invalid', 'This router forwards one port per rule.')
    if (!f.enabled) throw new RouterError('invalid', 'This router cannot keep a rule switched off.')
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(f.internalIp)) throw new RouterError('invalid', 'Not an IP address.')
    const rules = await this.#rules()
    if (rules.length >= 16) throw new RouterError('limit_reached', 'The router holds at most 16 rules.')
    if (rules.some((r) => r.split(',')[2] === String(f.externalStart))) throw new RouterError('invalid', 'That outside port is already forwarded.')
    await this.#saveRules([...rules, [f.internalIp, f.internalPort, f.externalStart, PROTOCOL[f.protocol]].join(',')])
  }

  async removeForward(id: string) {
    const rules = await this.#rules()
    if (rules.includes(id)) await this.#saveRules(rules.filter((r) => r !== id))
  }

  async #upnp() {
    return str(list(await this.#call('goform/GetUpnpCfg'))[0]?.upnpEn)
  }

  async toggles(): Promise<Toggle[]> {
    const value = await this.#upnp()
    return value === '0' || value === '1' ? [{ id: 'upnp', value, options: ['0', '1'] }] : []
  }

  async setToggle(id: string, value: string) {
    if (id !== 'upnp' || (value !== '0' && value !== '1')) throw new RouterError('invalid', 'No such setting.')
    await this.#write('goform/SetUpnpCfg', { upnpEn: value })
    if ((await this.#upnp()) !== value) throw new RouterError('rejected', 'The router did not keep the change.')
  }

  async reboot() {
    await this.#call('goform/SysToolReboot', '')
  }
}

export const tenda: Family = {
  id: 'tenda',
  models: ['AC5', 'AC6', 'AC7', 'AC8', 'AC10', 'AC15', 'F3', 'F6', 'N301'],
  async detect({ text, headers }, probe) {
    // Signed out, "/" bounces to /login.html.
    const page = /login\.html/.test(String(headers.location ?? '')) ? (await probe('/login.html'))?.text ?? '' : text
    return /<title>\s*Tenda\b/i.test(page) && /id="login-password"|class="form-login/.test(page) ? 'Tenda router' : null
  },
  create: (http) => new Tenda(http),
}
