/** Every router family implements this. Optional methods are capabilities: the UI hides what a driver lacks. */

export type Band = '2.4' | '5' | 'lan' | 'unknown'

/**
 * `known`: the router accepted this login before, so a refusal it does not count means it is busy, not that the password is wrong.
 * `session`: what Driver.session() gave last, to come back to.
 */
export interface Credentials { username: string; password: string; known?: boolean; session?: string }

export interface RouterInfo {
  model: string
  vendor: string
  firmware?: string
  hardware?: string
  serial?: string
  mac?: string
  uptimeSec?: number
  cpuPct?: number
  memPct?: number
  temperatureC?: number
}

export interface Device {
  mac: string // AA:BB:CC:DD:EE:FF
  ip: string
  hostname: string
  band: Band
  online: boolean
  blocked: boolean
  rssiDbm?: number
  linkMbps?: number
  connectedSec?: number
  limitDownMbps?: number
  limitUpMbps?: number
  rxBytes?: number
  txBytes?: number
}

export interface LineStats {
  kind: 'dsl' | 'fiber' | 'cellular'
  up: boolean
  mode?: string
  downKbps?: number
  upKbps?: number
  maxDownKbps?: number
  maxUpKbps?: number
  snrDownDb?: number
  snrUpDb?: number
  attenuationDownDb?: number
  attenuationUpDb?: number
  crcDown?: number
  crcUp?: number
  rxPowerDbm?: number
  txPowerDbm?: number
  temperatureC?: number
  /** 4G and 5G home routers. `mode` holds the network in use: '3G', '4G', '4G+', '5G'. */
  operator?: string
  band?: string // 'B3', 'B1+B3', 'n78'
  rsrpDbm?: number
  rsrqDb?: number
  sinrDb?: number
  bars?: number // 0 to 5
}

/** The SIM side of a 4G or 5G home router. */
export interface MobileInfo {
  sim?: 'ok' | 'missing' | 'pin' | 'puk'
  roaming?: boolean
  /** Counted by the router since its monthly reset, which can differ from the provider's own count. */
  monthRxBytes?: number
  monthTxBytes?: number
  /** Which networks the router may use. `networkOptions` lists what it accepts, e.g. ['auto', '4G', '3G']. */
  network?: string
  networkOptions?: string[]
}

export interface Sms { id: string; from: string; text: string; at: number; unread: boolean }

export interface WanStatus {
  connected: boolean
  type?: string
  ip?: string
  gateway?: string
  dns?: string[]
  username?: string
  uptimeSec?: number
  rxBytes?: number
  txBytes?: number
}

export interface WifiNetwork {
  id: string
  band: '2.4' | '5'
  ssid: string
  enabled: boolean
  hidden?: boolean
  guest?: boolean
  password?: string
  security?: string
  securityOptions?: string[]
  channel?: number // 0 = auto
  channelOptions?: number[]
  width?: string
  widthOptions?: string[]
  powerPct?: number
  maxClients?: number
  wps?: boolean
}
export type WifiPatch = Partial<Pick<WifiNetwork,
  'ssid' | 'enabled' | 'hidden' | 'password' | 'security' | 'channel' | 'width' | 'powerPct' | 'maxClients' | 'wps'>>

export interface LanSettings {
  routerIp: string
  subnet: string
  dhcpEnabled: boolean
  rangeStart: string
  rangeEnd: string
  leaseSec?: number
  dnsAuto: boolean
  dns: string[]
}
export type LanPatch = Partial<Omit<LanSettings, 'routerIp' | 'subnet'>>

export interface PortForward {
  id: string
  name: string
  enabled: boolean
  protocol: 'TCP' | 'UDP' | 'TCP/UDP'
  externalStart: number
  externalEnd: number
  internalIp: string
  internalPort: number
}

/** A plain on/off or choice setting a driver exposes (UPnP, WPS, firewall level, LEDs…). */
export interface Toggle {
  id: string
  value: string
  options: string[] // ['0','1'] renders as a switch
}

/** A home address the router always gives to the same device. */

/** Hours when the router switches something off by itself. Minutes from midnight on the router's own clock; `days` holds digits, 0 is Sunday. */
export interface OffHours { enabled: boolean; start: number; stop: number; days: string }

/** Every port that nothing else claims goes to this one device. */
export interface Dmz { enabled: boolean; ip: string }

export interface Ddns { enabled: boolean; provider: string; host: string; username: string; /** The services this router can sign in to. */ providers?: string[] }

export interface Driver {
  readonly family: string
  login(c: Credentials): Promise<void>
  logout(): Promise<void>
  /** The open session, for a router with one seat: closed without signing out, Bawaba would find its own old session in it. */
  session?(): string | undefined
  info(): Promise<RouterInfo>
  devices(): Promise<Device[]>
  line?(): Promise<LineStats>
  wan?(): Promise<WanStatus>
  reconnect?(): Promise<void>
  wifi?(): Promise<WifiNetwork[]>
  setWifi?(id: string, patch: WifiPatch): Promise<void>
  lan?(): Promise<LanSettings>
  setLan?(patch: LanPatch): Promise<void>
  setBlocked?(mac: string, blocked: boolean, name: string): Promise<void>
  /** Cut everyone except `keepMac`, or restore. */
  setLockdown?(on: boolean, keepMac: string): Promise<void>
  setLimit?(mac: string, limit: { downMbps?: number; upMbps?: number }): Promise<void>
  blockedSites?(): Promise<string[]>
  setSiteBlocked?(domain: string, blocked: boolean): Promise<void>
  forwards?(): Promise<PortForward[]>
  addForward?(f: Omit<PortForward, 'id'>): Promise<void>
  removeForward?(id: string): Promise<void>
  toggles?(): Promise<Toggle[]>
  setToggle?(id: string, value: string): Promise<void>
  changePassword?(oldPw: string, newPw: string): Promise<void>
  mobile?(): Promise<MobileInfo>
  setNetwork?(network: string): Promise<void>
  /** Newest first. Providers send usage warnings and offers here. */
  messages?(): Promise<Sms[]>
  /** When Wi-Fi switches itself off, for example at night. */
  wifiHours?(): Promise<OffHours>
  setWifiHours?(h: OffHours): Promise<void>
  dmz?(): Promise<Dmz>
  setDmz?(d: Dmz): Promise<void>
  ddns?(): Promise<Ddns>
  setDdns?(d: Ddns & { password?: string }): Promise<void>
  reboot?(): Promise<void>
  /** Cookie header and landing path for the embedded original router page. */
  native?(): { cookie: string; path: string }
}

/** Methods a driver may lack; sent to the UI as its capability list. */
export const OPTIONAL = [
  'line', 'wan', 'reconnect', 'wifi', 'setWifi', 'lan', 'setLan', 'setBlocked', 'setLockdown', 'setLimit',
  'blockedSites', 'setSiteBlocked', 'forwards', 'addForward', 'removeForward', 'toggles', 'setToggle',
  'changePassword', 'reboot', 'native', 'mobile', 'setNetwork', 'messages',
  'wifiHours', 'setWifiHours', 'dmz', 'setDmz', 'ddns', 'setDdns',
] as const

export type ErrorCode =
  | 'unreachable' | 'bad_credentials' | 'locked' | 'session_busy' | 'expired' | 'cert_changed' | 'elsewhere' | 'unsure'
  | 'rejected' | 'unsupported' | 'invalid' | 'limit_reached' | 'bad_code'
  | 'app_locked' | 'not_found' | 'needs_location' | 'location_off' | 'needs_network' | 'needs_lock'

export class RouterError extends Error {
  code: ErrorCode
  detail: Record<string, unknown>
  constructor(code: ErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

export function normMac(raw: string): string {
  const hex = raw.replace(/[^0-9a-f]/gi, '').toUpperCase()
  if (hex.length !== 12) throw new RouterError('invalid', `Not a MAC address: ${raw.slice(0, 24)}`)
  return hex.match(/../g)!.join(':')
}

/** Phones hide behind random MACs: second hex digit is 2, 6, A or E. */
/** Stands in for a hardware address where only the IP address is known, as in the Android app without a sign-in. */
export const ipMac = (ip: string) => `02:00:${ip.split('.').map((n) => Number(n).toString(16).padStart(2, '0')).join(':')}`.toUpperCase()
/** The other way round: this device is known by its IP address only, and the router can give that one to somebody else tomorrow. */
export const isIpMac = (mac: string) => mac.startsWith('02:00:')
/** What to call a device that has no name: its hardware address, or the IP address that stands in for it. */
export const macLabel = (mac: string) => (isIpMac(mac) ? mac.split(':').slice(2).map((x) => parseInt(x, 16)).join('.') : mac)
export const isRandomMac = (mac: string) => /^.[26AE]/i.test(mac)
