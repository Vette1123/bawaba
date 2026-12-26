import { createCipheriv, createDecipheriv } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LineStats, type RouterInfo,
  type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/** Fiberhome HG6145D2 GPON ONT: everything is `/cgi-bin/ajax?ajaxmethod=…`; one admin session at a time. */
type Json = Record<string, unknown>
const AJAX = '/cgi-bin/ajax'
const LEGACY_KEY = 'opqrstuvwxyz{|}~' // login key on firmware without get_acs_random
const READ_KEY = '6HTTk7Vd6EkgkLVL' // SSID and PSK come back encrypted with this
const DEVICE_METHODS = [
  'get_all_devices_info', 'get_lan_devices', 'get_lan_host_info', 'get_associated_device_info', 'get_wifi_clients', 'get_dhcp_client_list',
]
const RADIOS = [
  { band: '2.4', get: 'get_wifi_status', set: 'setWlanAdvancedCfg' },
  { band: '5', get: 'get_wifi_status_5G', set: 'setWlanAdvancedCfg_5G' },
] as const

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
const num = (v: unknown) => {
  const n = parseFloat(str(v))
  return Number.isFinite(n) ? n : undefined
}
const parse = (text: string): Json | null => {
  try {
    const j: unknown = JSON.parse(text.slice(Math.max(0, text.indexOf('{'))))
    return j && typeof j === 'object' ? (j as Json) : null
  } catch {
    return null
  }
}
/** The page's own rule for the per-request key. */
const acsKey = (acsRandom: string) => acsRandom.substring(6).slice(0, -7)
const encrypt = (plain: string, key: string) => {
  const c = createCipheriv(`aes-${key.length * 8}-cbc`, key, key)
  return Buffer.concat([c.update(plain, 'utf8'), c.final()]).toString('hex').toUpperCase()
}
const decrypt = (hex: unknown) => {
  try {
    const d = createDecipheriv('aes-128-cbc', READ_KEY, READ_KEY)
    return Buffer.concat([d.update(Buffer.from(str(hex), 'hex')), d.final()]).toString('utf8')
  } catch {
    return ''
  }
}
const objectsIn = (node: unknown): Json[] => {
  if (!node || typeof node !== 'object') return []
  const inner = Object.values(node).flatMap(objectsIn)
  return Array.isArray(node) ? inner : [node as Json, ...inner]
}

export class Fiberhome implements Driver {
  readonly family = 'fiberhome'
  http: RouterHttp
  #creds: Credentials | null = null
  #again = new SignInAgain()

  constructor(http: RouterHttp) {
    this.http = http
  }

  async #get(method: string, extra: Record<string, string> = {}) {
    const q = new URLSearchParams({ ajaxmethod: method, ...extra, _: String(Date.now()) })
    const r = await this.http.request(`${AJAX}?${q}`, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
    return r.status === 200 ? parse(r.text) : null
  }

  async #post(method: string, form: Record<string, string>) {
    const r = await this.http.request(AJAX, { form: { ...form, ajaxmethod: method }, headers: { 'X-Requested-With': 'XMLHttpRequest' } })
    return r.status === 200 ? parse(r.text) : null
  }

  /** A session id, plus the encryption key on firmware that hands one out. */
  async #ticket() {
    const acs = await this.#get('get_acs_random')
    const key = acsKey(str(acs?.acsRandom))
    if ([16, 24, 32].includes(key.length)) return { sessionid: str(acs?.sessionid), key }
    const sessionid = str((await this.#get('get_refresh_sessionid'))?.sessionid)
    if (!sessionid) throw new RouterError('unsupported', 'The router did not issue a session id.')
    return { sessionid, key: null }
  }

  async login(c: Credentials) {
    this.#creds = null
    const { sessionid, key } = await this.#ticket()
    const r = await this.#post('do_login', { username: c.username, loginpd: encrypt(c.password, key ?? LEGACY_KEY), port: '0', sessionid })
    const result = num(r?.login_result)
    if (result === 1) throw new RouterError('session_busy', 'Someone else is signed in to the router. Sign out there first.')
    if (result === 2) throw new RouterError('locked', 'Too many wrong passwords. Restart the router to unlock it.')
    if (result !== 0 && (result !== undefined || !(await this.#signedIn()))) {
      throw new RouterError('bad_credentials', 'Wrong username or password.', { code: result })
    }
    this.#creds = c
  }

  async #signedIn() {
    return num((await this.#get('get_login_user'))?.session_valid) === 1
  }

  async logout() {
    if (!this.#creds) return
    this.#creds = null
    const { sessionid } = await this.#ticket()
    await this.#post('do_logout', { sessionid, username: 'common' })
    this.http.cookies.clear()
  }

  async #read(method: string): Promise<Json> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    let r = await this.#get(method)
    // Some methods answer session_valid 0 because of the account's role, so check before signing in again.
    if (num(r?.session_valid) === 0 && !(await this.#signedIn())) {
      await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
      r = await this.#get(method)
    }
    if (!r || num(r.session_valid) === 0) throw new RouterError('unsupported', `The router does not answer ${method}.`)
    return r
  }

  async info(): Promise<RouterInfo> {
    const b = await this.#read('get_base_info')
    const total = num(b.mem_total), free = num(b.mem_free)
    return {
      vendor: 'Fiberhome', model: str(b.ModelName) || 'Fiberhome ONT',
      firmware: str(b.SoftwareVersion) || undefined, hardware: str(b.HardwareVersion) || undefined,
      mac: str(b.brmac) ? normMac(str(b.brmac)) : undefined,
      uptimeSec: num(b.uptime), cpuPct: num(b.cpu_usage), temperatureC: num(b.transceivertemperature),
      memPct: total && free !== undefined ? Math.round((1 - free / total) * 100) : undefined,
    }
  }

  async line(): Promise<LineStats> {
    const b = await this.#read('get_base_info')
    const rx = num(b.rxpower)
    return {
      kind: 'fiber', up: rx !== undefined && rx > -35, mode: str(b.ponmode) || undefined,
      rxPowerDbm: rx, txPowerDbm: num(b.txpower), temperatureC: num(b.transceivertemperature),
    }
  }

  async wan(): Promise<WanStatus> {
    const all = objectsIn((await this.#read('get_allwan_info')).wan)
    const w = all.find((x) => /INTERNET/i.test(str(x.Name))) ?? all[0]
    const b = await this.#read('get_base_info')
    return {
      connected: str(w?.ConnectionStatus).toLowerCase() === 'connected',
      ip: str(w?.ExternalIPAddress).replaceAll('_point_', '.') || undefined,
      rxBytes: num(b.ponBytesReceived), txBytes: num(b.ponBytesSent),
    }
  }

  /** Firmware builds name this list differently; these are reads, so trying each is harmless. */
  async devices(): Promise<Device[]> {
    for (const method of DEVICE_METHODS) {
      const r = await this.#read(method).catch((e: RouterError) => { if (e.code === 'unsupported') return null; throw e })
      const out = new Map<string, Device>()
      for (const o of objectsIn(r)) {
        const raw = str(o.mac ?? o.MAC ?? o.mac_addr ?? o.MACAddress ?? o.MacAddress)
        if (!/^([0-9a-f]{2}[:-]?){6}$/i.test(raw)) continue
        const mac = normMac(raw)
        const port = str(o.interface ?? o.InterfaceType ?? o.ssid ?? o.conn_type)
        const band: Band = /5\s*g|ssid[5-8]/i.test(port) ? '5' : /2\.4|2g|ssid[1-4]|wlan|wi-?fi/i.test(port) ? '2.4' : /lan|eth/i.test(port) ? 'lan' : 'unknown'
        out.set(mac, {
          mac, band, blocked: false,
          ip: str(o.ip ?? o.ip_addr ?? o.IPAddress), hostname: str(o.hostname ?? o.host_name ?? o.HostName ?? o.device_name),
          online: !/^(0|false|offline)$/i.test(str(o.active ?? o.online ?? o.Active)),
          rssiDbm: num(o.rssi ?? o.RSSI) || undefined,
        })
      }
      if (out.size) return [...out.values()]
    }
    throw new RouterError('unsupported', 'This firmware does not list connected devices in a way Bawaba knows.')
  }

  async #radio(radio: (typeof RADIOS)[number]) {
    const r = await this.#read(radio.get)
    const list = r.wifi_status ?? r.wifi_status5g
    return (Array.isArray(list) ? (list as Json[]) : []).map((entry, i) => ({ entry, index: str(entry.index) || String(i + 1) }))
  }

  async wifi(): Promise<WifiNetwork[]> {
    const out: WifiNetwork[] = []
    for (const radio of RADIOS) {
      for (const { entry, index } of await this.#radio(radio)) {
        out.push({
          id: `${radio.band}:${index}`, band: radio.band, ssid: decrypt(entry.SSID), enabled: str(entry.Enable) !== '0',
          password: decrypt(entry.PreSharedKey) || undefined, security: str(entry.BeaconType) || undefined,
        })
      }
    }
    return out
  }

  /** Only name and password; every other field goes back as read. */
  async setWifi(id: string, patch: WifiPatch) {
    const [band, index] = id.split(':')
    const radio = RADIOS.find((r) => r.band === band)
    if (Object.entries(patch).some(([k, v]) => v !== undefined && k !== 'ssid' && k !== 'password')) {
      throw new RouterError('unsupported', 'On this router only the Wi-Fi name and password can be changed here.')
    }
    const find = async () => (radio ? (await this.#radio(radio)).find((n) => n.index === index)?.entry : undefined)
    const cur = await find()
    if (!radio || !cur) throw new RouterError('invalid', 'No such Wi-Fi network.')
    const ssid = patch.ssid ?? decrypt(cur.SSID)
    const psk = patch.password ?? decrypt(cur.PreSharedKey)
    const keep = ['Enable', 'isolation_enable', 'X_FH_SSIDHide', 'BeaconType', 'WPAEncryptionModes']
    if (!ssid || !psk || keep.some((k) => str(cur[k]) === '')) {
      throw new RouterError('unsupported', 'The router did not report all current Wi-Fi settings, so nothing was changed.')
    }
    const { sessionid, key } = await this.#ticket()
    if (!key) throw new RouterError('unsupported', 'This firmware does not allow changing Wi-Fi from here.')
    await this.#post(radio.set, {
      wifiIndex: index!, ...Object.fromEntries(keep.map((k) => [k, str(cur[k])])),
      SSID: encrypt(ssid, key), PreSharedKey: encrypt(psk, key),
      X_FH_WPARekeyInterval: str(cur.X_FH_WPARekeyInterval) || '86400', duration: '0', sessionid,
    })
    const after = await find()
    if (decrypt(after?.SSID) !== ssid || decrypt(after?.PreSharedKey) !== psk) {
      throw new RouterError('rejected', 'The router did not save the Wi-Fi change.')
    }
  }

  async reboot() {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    const { sessionid } = await this.#ticket()
    let r: Json | null
    try {
      r = await this.#get('set_onu_reboot', { sessionid })
    } catch (e) {
      if (e instanceof RouterError && e.code === 'unreachable') return // it can hang up while restarting
      throw e
    }
    if (!r || num(r.session_valid) === 0 || str(r.success) === 'false') throw new RouterError('rejected', 'The router refused to restart.')
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: '/' }
  }
}

export const fiberhome: Family = {
  id: 'fiberhome',
  models: ['HG6145D2'],
  async detect({ text }, probe) {
    const model = text.match(/HG6\d{3}[A-Z0-9]*/)?.[0] ?? 'Fiberhome ONT'
    if (/fiberhome|login_inter\.html/i.test(text)) return model
    const acs = await probe(`${AJAX}?ajaxmethod=get_acs_random`)
    return acs && str(parse(acs.text)?.acsRandom) ? model : null
  },
  create: (http) => new Fiberhome(http),
}
