import { isIPv4 } from 'node:net'
import { forgetLogin, loadLogin, saveLogin } from './keychain.ts'
import { logEvent } from './db.ts'
import { normMac, OPTIONAL, RouterError, type Driver } from './drivers/types.ts'
import { session, wake } from './session.ts'

export type Args = Record<string, unknown>

export const bad = (m: string): never => { throw new RouterError('invalid', m) }
export const str = (v: unknown, name: string, max = 128) => (typeof v === 'string' && v.length <= max ? v : bad(`${name} must be text up to ${max} characters.`))
export const text = (v: unknown, name: string, max = 128) => str(v, name, max).trim() || bad(`${name} is required.`)
export const bool = (v: unknown, name: string) => (typeof v === 'boolean' ? v : bad(`${name} must be true or false.`))
export const int = (v: unknown, name: string, lo: number, hi: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : bad(`${name} must be between ${lo} and ${hi}.`))
const numeric = (v: unknown, name: string, lo: number, hi: number) => (typeof v === 'number' && v >= lo && v <= hi ? v : bad(`${name} must be between ${lo} and ${hi}.`))
const ip = (v: unknown, name: string) => (typeof v === 'string' && isIPv4(v) ? v : bad(`${name} must be an IPv4 address.`))
export const privateIp = (v: unknown, name: string) => {
  const a = ip(v, name)
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) ? a : bad(`${name} must be a local address.`)
}
/** Router fields end up inside its own HTML and config; control characters break both. */
const plain = (v: string, name: string) => (/[\x00-\x1f\x7f]/.test(v) ? bad(`${name} contains characters the router can't store.`) : v)
const domain = (v: unknown) => {
  const d = text(v, 'Site', 253).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0]!
  return /^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(d) ? d : bad('Enter a site like example.com.')
}
const optional = <T>(a: Args, key: string, f: (v: unknown, name: string) => T) => (a[key] === undefined ? {} : { [key]: f(a[key], key) })

export const validIps = (v: unknown) => (Array.isArray(v) && v.length >= 1 && v.length <= 2 ? v.map((x) => ip(x, 'DNS server')) : bad('Give one or two DNS servers.'))

function wifiPassword(v: unknown) {
  const p = plain(str(v, 'Wi-Fi password', 63), 'Wi-Fi password')
  return p.length >= 8 ? p : bad('Wi-Fi password needs 8 to 63 characters.')
}

/** Every driver call the UI may make, with its argument checks. Nothing else is reachable. */
const calls: { [K in (typeof OPTIONAL)[number]]?: (d: Driver, a: Args) => Promise<unknown> } = {
  wifi: (d) => d.wifi!(),
  setWifi: (d, a) => {
    const p = (a.patch ?? {}) as Args
    return d.setWifi!(text(a.id, 'Network'), {
      ...optional(p, 'ssid', (v) => {
        const s = plain(text(v, 'Network name', 32), 'Network name')
        return Buffer.byteLength(s) <= 32 ? s : bad('Network name is too long (32 bytes, Arabic letters use two each).')
      }),
      ...optional(p, 'password', wifiPassword), ...optional(p, 'enabled', bool), ...optional(p, 'hidden', bool), ...optional(p, 'wps', bool),
      ...optional(p, 'security', (v) => text(v, 'Security', 40)), ...optional(p, 'width', (v) => text(v, 'Channel width', 20)),
      ...optional(p, 'channel', (v) => int(v, 'Channel', 0, 196)), ...optional(p, 'powerPct', (v) => int(v, 'Power', 5, 100)),
      ...optional(p, 'maxClients', (v) => int(v, 'Device limit', 1, 128)),
    })
  },
  lan: (d) => d.lan!(),
  setLan: (d, a) => d.setLan!({
    ...optional(a, 'dhcpEnabled', bool), ...optional(a, 'dnsAuto', bool), ...optional(a, 'dns', validIps),
    ...optional(a, 'rangeStart', privateIp), ...optional(a, 'rangeEnd', privateIp), ...optional(a, 'leaseSec', (v) => int(v, 'Lease', 60, 2_592_000)),
  }),
  setLimit: (d, a) => d.setLimit!(normMac(text(a.mac, 'Device')), {
    ...(a.downMbps ? { downMbps: numeric(a.downMbps, 'Download limit', 0.1, 1000) } : {}), ...(a.upMbps ? { upMbps: numeric(a.upMbps, 'Upload limit', 0.1, 1000) } : {}),
  }),
  blockedSites: (d) => d.blockedSites!(),
  setSiteBlocked: (d, a) => d.setSiteBlocked!(domain(a.site), bool(a.blocked, 'blocked')),
  forwards: (d) => d.forwards!(),
  addForward: (d, a) => {
    const lo = int(a.externalStart, 'Port', 1, 65535)
    const hi = int(a.externalEnd ?? lo, 'Port', lo, 65535)
    const protocol = ['TCP', 'UDP', 'TCP/UDP'].includes(a.protocol as string) ? (a.protocol as 'TCP') : bad('Protocol must be TCP, UDP or both.')
    return d.addForward!({ name: plain(text(a.name, 'Name', 32), 'Name'), enabled: true, protocol, externalStart: lo, externalEnd: hi, internalIp: privateIp(a.internalIp, 'Device address'), internalPort: int(a.internalPort ?? lo, 'Port', 1, 65535) })
  },
  removeForward: (d, a) => d.removeForward!(text(a.id, 'Rule', 200)),
  toggles: (d) => d.toggles!(),
  setToggle: (d, a) => d.setToggle!(text(a.id, 'Setting', 60), str(a.value, 'Value', 60)),
  changePassword: (d, a) => d.changePassword!(str(a.oldPassword, 'Current password'), plain(text(a.newPassword, 'New password', 64), 'New password')),
  line: (d) => d.line!(),
  wifiHours: (d) => d.wifiHours!(),
  setWifiHours: (d, a) => {
    const days = str(a.days, 'Days', 7), start = int(a.start, 'Start', 0, 1439), stop = int(a.stop, 'End', 0, 1439)
    if (!/^[0-6]{1,7}$/.test(days)) bad('Pick at least one day.')
    if (start === stop) bad('Pick a start and a different end.')
    return d.setWifiHours!({ enabled: bool(a.enabled, 'Enabled'), start, stop, days })
  },
  dmz: (d) => d.dmz!(),
  setDmz: (d, a) => { const enabled = bool(a.enabled, 'Enabled'); return d.setDmz!({ enabled, ip: enabled || a.ip ? privateIp(a.ip, 'Device address') : '' }) },
  ddns: (d) => d.ddns!(),
  setDdns: (d, a) => d.setDdns!({
    enabled: bool(a.enabled, 'Enabled'), provider: plain(text(a.provider, 'Service', 60), 'Service'), host: plain(text(a.host, 'Address', 120), 'Address'),
    username: plain(text(a.username, 'Username', 80), 'Username'), ...(a.password ? { password: str(a.password, 'Password', 80) } : {}),
  }),
  mobile: (d) => d.mobile!(),
  setNetwork: (d, a) => d.setNetwork!(text(a.network, 'Network', 40)),
  messages: (d) => d.messages!(),
  reconnect: (d) => d.reconnect!(),
  reboot: (d) => d.reboot!(),
}
export const READS = new Set(['wifi', 'lan', 'blockedSites', 'forwards', 'toggles', 'mobile', 'messages', 'line', 'wifiHours', 'dmz', 'ddns'])


/** A saved login follows the new password. If it cannot, it goes: the old one would only cost the owner a try. */
async function keepLogin(id: string, password: string) {
  const login = await loadLogin(id)
  if (login) await saveLogin(id, { ...login, password }).catch(() => forgetLogin(id))
}

export type By = 'user' | 'assistant' | 'ai'
/** The single way to change the router: validated, logged, and followed by a fresh poll. */
export async function call(method: string, args: Args = {}, by: By = 'user'): Promise<unknown> {
  const run = Object.hasOwn(calls, method) ? calls[method as keyof typeof calls] : undefined
  const { driver, router } = session.need()
  if (!run || !(session.capabilities as string[]).includes(method)) throw new RouterError('unsupported', 'This router does not offer that.')
  // The log names the network as it was. Asked before the change, because the change may be to its name.
  const network = method === 'setWifi' ? (await session.turn(() => driver.wifi!()).catch(() => [])).find((n) => n.id === args.id)?.ssid : undefined
  const device = method === 'setLimit' ? session.snapshot?.devices.find((d) => d.mac === normMac(String(args.mac)))?.name : undefined
  const out = await session.turn(() => run(driver, args))
  if (method === 'changePassword') await session.turn(() => keepLogin(router.id, String(args.newPassword).trim()), false) // a reading saves its session there too
  if (!READS.has(method)) {
    logEvent(router.id, method, { ...optional({ name: network ?? device }, 'name', String), ...Object.fromEntries(Object.entries({ ...args, ...(args.patch as Args) }).filter(([k]) => !/password|patch|username/i.test(k))), by })
    wake()
  }
  return out ?? { ok: true }
}
