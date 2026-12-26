import { constants, createCipheriv, createDecipheriv, createHash, createPublicKey, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto'
import { SignInAgain } from './again.ts'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LanPatch, type LanSettings, type RouterInfo,
  type WanStatus, type WifiNetwork, type WifiPatch,
} from './types.ts'

/**
 * TP-Link Archer (LuCI) web UI: forms posted under /cgi-bin/luci/;stok=…, JSON back. The password is RSA encrypted;
 * newer firmware also wraps every request in AES-128-CBC with an RSA signature, older sends plain forms.
 */
type Json = Record<string, any>
interface Session { stok: string; aes?: { key: string; iv: string; hash: string; rsa: KeyObject; seq: number } }

const WIFI = ['wireless_2g', 'wireless_5g', 'guest_2g', 'guest_5g']
const rsaKey = ([n, e]: string[]) => {
  const b64 = (hex: string) => Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex').toString('base64url')
  return createPublicKey({ key: { kty: 'RSA', n: b64(n!), e: b64(e!) }, format: 'jwk' })
}
const rsa = (key: KeyObject, text: string) => publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(text)).toString('hex')
const on = (v: unknown) => ['on', 'yes', 'true', '1'].includes(String(v).toLowerCase())
const num = (v: unknown) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : undefined)
const ip = (v: unknown) => (typeof v === 'string' && v && v !== '0.0.0.0' ? v : undefined)
const pct = (v: unknown) => (num(v) === undefined ? undefined : Math.round(num(v)! <= 1 ? num(v)! * 100 : num(v)!))
const invalid = (m: string) => new RouterError('invalid', m)
const unsupported = (m: string) => new RouterError('unsupported', m)
const rejected = () => new RouterError('rejected', 'The router did not keep the change.')
const json = (text: string): Json | undefined => {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? v : undefined
  } catch {
    return undefined
  }
}

export class TpLinkWeb implements Driver {
  readonly family = 'tplink-web'
  http: RouterHttp
  #creds: Credentials | null = null
  #again = new SignInAgain()
  #session: Session | null = null

  constructor(http: RouterHttp) {
    this.http = http
  }

  /** One exchange, unwrapped. `login` adds the AES key to the signature so the router learns it. */
  async #call(stok: string, path: string, form: Record<string, string>, aes?: Session['aes'], login = false) {
    let body = new URLSearchParams(form).toString()
    if (aes) {
      const c = createCipheriv('aes-128-cbc', aes.key, aes.iv)
      const data = Buffer.concat([c.update(body, 'utf8'), c.final()]).toString('base64')
      const plain = `${login ? `k=${aes.key}&i=${aes.iv}&` : ''}h=${aes.hash}&s=${aes.seq + data.length}`
      const sign = plain.match(/.{1,53}/g)!.map((part) => rsa(aes.rsa, part)).join('')
      body = new URLSearchParams({ sign, data }).toString()
    }
    const r = await this.http.request(`/cgi-bin/luci/;stok=${stok}/${path}`, {
      method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${this.http.origin}/webpages/index.html` },
    })
    let reply = json(r.text)
    if (aes && typeof reply?.data === 'string') {
      try {
        const d = createDecipheriv('aes-128-cbc', aes.key, aes.iv)
        reply = json(Buffer.concat([d.update(Buffer.from(reply.data, 'base64')), d.final()]).toString('utf8'))
      } catch {
        reply = undefined
      }
    }
    return { status: r.status, reply }
  }

  async login(c: Credentials) {
    this.#creds = null
    this.#session = null
    this.http.cookies.clear()
    const pwd = (await this.#call('', 'login?form=keys', { operation: 'read' })).reply?.data?.password
    if (!Array.isArray(pwd)) throw unsupported('The router did not send its sign-in key.')
    const auth = (await this.#call('', 'login?form=auth', { operation: 'read' })).reply?.data
    let aes: Session['aes']
    if (auth?.seq !== undefined && Array.isArray(auth.key)) {
      aes = {
        key: randomBytes(8).toString('hex'), iv: randomBytes(8).toString('hex'), rsa: rsaKey(auth.key), seq: Number(auth.seq),
        hash: createHash('md5').update((c.username || 'admin') + c.password).digest('hex'),
      }
    }
    if (Buffer.byteLength(c.password) > 117) throw invalid('This router cannot take a password that long.')
    // The web page adds confirm=true to push out whoever is signed in. Never done here.
    const { status, reply } = await this.#call('', 'login?form=login', { operation: 'login', password: rsa(rsaKey(pwd), c.password) }, aes, true)
    const stok = reply?.data?.stok
    if (!reply?.success || !stok) {
      const code = String(reply?.errorcode ?? reply?.data?.errorcode ?? '')
      if (/user conflict/i.test(code)) throw new RouterError('session_busy', 'Someone else is signed in to the router.')
      const left = num(reply?.data?.attemptsAllowed)
      if (/exceeded max attempts/i.test(code) || left === 0) throw new RouterError('locked', 'Too many wrong passwords. The router is locked for now.')
      if (!reply) throw unsupported(`The router did not understand the sign-in (HTTP ${status}).`)
      throw new RouterError('bad_credentials', 'Wrong password.', { code, attemptsLeft: left })
    }
    this.#session = { stok, aes }
    this.#creds = c
  }

  async logout() {
    const s = this.#session
    this.#creds = null
    this.#session = null
    if (s) await this.#call(s.stok, 'admin/system?form=logout', { operation: 'write' }, s.aes)
    this.http.cookies.clear()
  }

  /** Signs in again once if the session ended. */
  async #req(path: string, form: Record<string, string> = { operation: 'read' }): Promise<any> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    if (!this.#session) await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
    const send = () => this.#call(this.#session!.stok, path, form, this.#session!.aes)
    const gone = (r: Awaited<ReturnType<typeof send>>) => r.status === 401 || r.status === 403 || r.reply?.errorcode === 'timeout'
    let r = await send()
    if (gone(r)) {
      await this.#again.run(this.#creds, (c) => this.login(c), (c) => { this.#creds = c })
      r = await send()
      if (gone(r)) throw new RouterError('expired', 'The router refused the request.')
    }
    if (r.status !== 200 || !r.reply?.success) {
      throw new RouterError('rejected', 'The router rejected the request.', { status: r.status, code: r.reply?.errorcode })
    }
    return r.reply.data ?? {}
  }

  /** Forms that a model lacks are skipped, but a lost session or connection is not. */
  #try(path: string, form?: Record<string, string>) {
    return this.#req(path, form).catch((e: RouterError) => { if (e.code !== 'rejected') throw e })
  }

  async info(): Promise<RouterInfo> {
    const fw = await this.#req('admin/firmware?form=upgrade')
    const st = (await this.#try('admin/status?form=all')) ?? {}
    return {
      vendor: 'TP-Link', model: fw.model || 'Archer', firmware: fw.firmware_version, hardware: fw.hardware_version,
      mac: st.lan_macaddr ? normMac(st.lan_macaddr) : undefined, cpuPct: pct(st.cpu_usage), memPct: pct(st.mem_usage),
    }
  }

  /** Polling (`full` off) stops as soon as nothing can be blocked, to spare the router. */
  async #access(full = true) {
    const enabled = on((await this.#req('admin/access_control?form=enable')).enable)
    const none = { enabled, mode: '', rows: [] as Json[], macs: [] as string[] }
    if (!full && !enabled) return none
    const mode: string = (await this.#req('admin/access_control?form=mode')).access_mode
    if (!full && mode !== 'black') return none
    const data = await this.#req('admin/access_control?form=black_list', { operation: 'load' })
    // An empty list comes back as {}.
    const rows: Json[] = Array.isArray(data) ? data : []
    const macs = rows.map((r) => (/[0-9a-f]/i.test(r.mac ?? '') ? normMac(r.mac) : ''))
    return { enabled, mode, rows, macs }
  }

  async devices(): Promise<Device[]> {
    const st = await this.#req('admin/status?form=all')
    const access = await this.#access(false).catch((e: RouterError) => { if (e.code !== 'rejected') throw e })
    const blocked = new Set(access?.enabled && access.mode === 'black' ? access.macs.filter(Boolean) : [])
    const out = new Map<string, Device>()
    const add = (list: unknown, wired: boolean) => {
      for (const d of Array.isArray(list) ? list : []) {
        if (!d.macaddr) continue
        const mac = normMac(d.macaddr)
        const type = String(d.wire_type ?? '')
        const band: Band = wired ? 'lan' : type.includes('2.4') ? '2.4' : type.startsWith('5') ? '5' : 'unknown'
        out.set(mac, { mac, ip: d.ipaddr ?? '', hostname: d.hostname ?? '', band, online: true, blocked: blocked.has(mac) })
      }
    }
    add(st.access_devices_wired, true)
    add(st.access_devices_wireless_host, false)
    add(st.access_devices_wireless_guest, false)
    for (const [i, mac] of (access?.macs ?? []).entries()) {
      if (blocked.has(mac) && !out.has(mac)) out.set(mac, { mac, ip: '', hostname: access!.rows[i]!.name ?? '', band: 'unknown', online: false, blocked: true })
    }
    return [...out.values()]
  }

  async setBlocked(mac: string, blocked: boolean, name: string) {
    const target = normMac(mac)
    const wire = target.replace(/:/g, '-')
    const before = await this.#access()
    const index = before.macs.indexOf(target)
    if (blocked) {
      if (before.mode !== 'black' && before.mode !== 'white') throw unsupported('The router did not say how its access control works.')
      // Switching it on would also start blocking whatever was left in the list.
      if (!before.enabled && before.macs.some((m) => m !== target)) throw unsupported('Access control is off but its list has other devices. Check it on the router page first.')
      if (before.enabled && before.mode !== 'black') throw unsupported('The router is using an allow list. Change that on its own page first.')
      if (index < 0) {
        await this.#req('admin/access_control?form=black_list', { operation: 'insert', new: JSON.stringify({ name: (name || wire).slice(0, 64), mac: wire }), index: '0' })
      }
      if (before.mode !== 'black') await this.#req('admin/access_control?form=mode', { operation: 'write', access_mode: 'black' })
      if (!before.enabled) await this.#req('admin/access_control?form=enable', { operation: 'write', enable: 'on' })
    } else {
      if (index < 0) return
      await this.#req('admin/access_control?form=black_list', { operation: 'remove', key: before.rows[index]!.mac, index: String(index) })
    }
    const after = await this.#access()
    if ((after.enabled && after.mode === 'black' && after.macs.includes(target)) !== blocked) throw rejected()
  }

  /** Field names come prefixed with the form name on some firmware and bare on other. */
  async #radio(form: string) {
    const data = await this.#try(`admin/wireless?form=${form}`)
    if (!data) return undefined
    const get = (k: string): string | undefined => data[`${form}_${k}`] ?? data[k]
    return get('ssid') === undefined ? undefined : get
  }

  async wifi(): Promise<WifiNetwork[]> {
    const out: WifiNetwork[] = []
    for (const form of WIFI) {
      const get = await this.#radio(form)
      if (!get) continue
      const key = get('psk_key')
      out.push({
        id: form, band: form.endsWith('5g') ? '5' : '2.4', ssid: get('ssid')!, enabled: on(get('enable')),
        hidden: get('hidden') === undefined ? undefined : on(get('hidden')), guest: form.startsWith('guest') || undefined,
        password: key && !/^\*+$/.test(key) ? key : undefined, security: get('encryption'), channel: num(get('channel')),
      })
    }
    return out
  }

  async setWifi(id: string, patch: WifiPatch) {
    const get = WIFI.includes(id) ? await this.#radio(id) : undefined
    if (!get) throw invalid('No such Wi-Fi network.')
    if (['security', 'width', 'powerPct', 'maxClients', 'wps'].some((k) => patch[k as keyof WifiPatch] !== undefined)) {
      throw unsupported('This router setting cannot be changed from here.')
    }
    const set: Record<string, string> = {}
    if (patch.enabled !== undefined) set.enable = patch.enabled ? 'on' : 'off'
    if (patch.ssid !== undefined) {
      if (!patch.ssid || Buffer.byteLength(patch.ssid) > 32) throw invalid('The network name must be 1 to 32 bytes.')
      set.ssid = patch.ssid
    }
    if (patch.hidden !== undefined) set.hidden = patch.hidden ? 'on' : 'off'
    if (patch.password !== undefined) {
      if (!/^[\x20-\x7e]{8,63}$/.test(patch.password)) throw invalid('The Wi-Fi password must be 8 to 63 characters.')
      if (get('encryption') === 'none') throw unsupported('This network has no password to change. Set up its security on the router page.')
      set.psk_key = patch.password
    }
    if (patch.channel !== undefined) {
      if (!Number.isInteger(patch.channel) || patch.channel < 1 || patch.channel > 177) throw unsupported('Pick a channel number. Automatic is set on the router page.')
      set.channel = String(patch.channel)
    }
    const keys = Object.keys(set)
    if (!keys.length) return
    // A lone on/off goes unprefixed; anything else carries the form name.
    const onlyEnable = keys.length === 1 && keys[0] === 'enable'
    const fields = Object.fromEntries(Object.entries(set).map(([k, v]) => [onlyEnable ? k : `${id}_${k}`, v]))
    await this.#req(`admin/wireless?form=${id}`, { operation: 'write', ...fields })
    const now = await this.#radio(id)
    const stuck = keys.every((k) => {
      const got = now?.(k)
      return k === 'psk_key' && (!got || /^\*+$/.test(got)) ? true : String(got) === set[k]
    })
    if (!stuck) throw rejected()
  }

  async wan(): Promise<WanStatus> {
    const s = await this.#req('admin/network?form=status_ipv4')
    return {
      connected: !!ip(s.wan_ipv4_ipaddr), type: s.wan_ipv4_conntype || undefined, ip: ip(s.wan_ipv4_ipaddr), gateway: ip(s.wan_ipv4_gateway),
      dns: [ip(s.wan_ipv4_pridns), ip(s.wan_ipv4_snddns)].filter((d) => d !== undefined),
    }
  }

  async lan(): Promise<LanSettings> {
    const s = await this.#req('admin/network?form=status_ipv4')
    const d = await this.#req('admin/dhcps?form=setting')
    const dns = [ip(d.pri_dns), ip(d.snd_dns)].filter((x) => x !== undefined)
    return {
      routerIp: s.lan_ipv4_ipaddr ?? '', subnet: s.lan_ipv4_netmask ?? '', dhcpEnabled: on(d.enable),
      rangeStart: d.ipaddr_start ?? '', rangeEnd: d.ipaddr_end ?? '',
      // The page counts the lease in minutes.
      leaseSec: num(d.leasetime) === undefined ? undefined : num(d.leasetime)! * 60, dnsAuto: dns.length === 0, dns,
    }
  }

  async setLan(patch: LanPatch) {
    const change: Record<string, string> = {}
    const address = (v: string) => {
      if (!/^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(v)) throw invalid(`Not an IP address: ${v.slice(0, 20)}`)
      return v
    }
    if (patch.dhcpEnabled !== undefined) change.enable = patch.dhcpEnabled ? 'on' : 'off'
    if (patch.rangeStart !== undefined) change.ipaddr_start = address(patch.rangeStart)
    if (patch.rangeEnd !== undefined) change.ipaddr_end = address(patch.rangeEnd)
    if (patch.leaseSec !== undefined) {
      const min = Math.round(patch.leaseSec / 60)
      if (!(min >= 1 && min <= 2880)) throw invalid('The lease time must be 1 to 2880 minutes.')
      change.leasetime = String(min)
    }
    if (patch.dnsAuto === true) Object.assign(change, { pri_dns: '0.0.0.0', snd_dns: '0.0.0.0' })
    else if (patch.dns !== undefined) {
      if (patch.dns.length > 2) throw invalid('The router takes two DNS servers at most.')
      change.pri_dns = patch.dns[0] ? address(patch.dns[0]) : '0.0.0.0'
      change.snd_dns = patch.dns[1] ? address(patch.dns[1]) : '0.0.0.0'
    }
    if (!Object.keys(change).length) return
    const d = await this.#req('admin/dhcps?form=setting')
    if (change.ipaddr_start !== undefined || change.ipaddr_end !== undefined) {
      const s = await this.#req('admin/network?form=status_ipv4')
      const n = (v: unknown) => address(String(v ?? '')).split('.').reduce((a, x) => a * 256 + Number(x), 0)
      const mask = n(s.lan_ipv4_netmask), net = (v: number) => (v & mask) >>> 0
      const start = n(change.ipaddr_start ?? d.ipaddr_start), end = n(change.ipaddr_end ?? d.ipaddr_end)
      if (start > end || net(start) !== net(n(s.lan_ipv4_ipaddr)) || net(end) !== net(start)) throw invalid('The address range must be inside the home network.')
    }
    const whole: Record<string, string> = {}
    for (const k of ['enable', 'leasetime', 'pri_dns', 'snd_dns', 'gateway', 'ipaddr_start', 'ipaddr_end', 'domain']) {
      const v = change[k] ?? d[k]
      if (v !== undefined && v !== '') whole[k] = String(v)
    }
    await this.#req('admin/dhcps?form=setting', { operation: 'write', ...whole })
    const now = await this.#req('admin/dhcps?form=setting')
    const stuck = Object.entries(change).every(([k, v]) => String(now[k] ?? '') === v || (v === '0.0.0.0' && !ip(now[k])))
    if (!stuck) throw rejected()
  }

  async reboot() {
    await this.#req('admin/system?form=reboot', { operation: 'write' })
      .catch((e: RouterError) => { if (e.code !== 'unreachable') throw e }) // it can hang up while restarting
    this.#session = null
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: '/' }
  }
}

export const tplinkWeb: Family = {
  id: 'tplink-web',
  models: ['Archer C6', 'Archer C7', 'Archer AX10', 'Archer AX20'],
  async detect({ text }, probe) {
    // OpenWrt also lives under /cgi-bin/luci, so the key form is what tells them apart. Deco signs in differently.
    if (!/\/webpages\/|tp-?link/i.test(text) || /\bdeco\b/i.test(text)) return null
    const keys = json((await probe('/cgi-bin/luci/;stok=/login?form=keys&operation=read'))?.text ?? '')?.data?.password
    if (!Array.isArray(keys) || !/^[0-9a-f]{128,}$/i.test(keys[0] ?? '')) return null
    return text.match(/Archer [A-Z]{0,2}\d+\w*/)?.[0] ?? 'TP-Link Archer'
  },
  create: (http) => new TpLinkWeb(http),
}
