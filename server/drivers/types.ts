/** Every router family implements this. Optional methods are capabilities: the UI hides what a driver lacks. */

export type Band = '2.4' | '5' | 'lan' | 'unknown'

/** `known`: the router accepted this login before, so a refusal it does not count means it is busy, not that the password is wrong. */
export interface Credentials { username: string; password: string; known?: boolean }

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
}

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

export interface Driver {
  readonly family: string
  login(c: Credentials): Promise<void>
  logout(): Promise<void>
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
  reboot?(): Promise<void>
  /** Cookie header and landing path for the embedded original router page. */
  native?(): { cookie: string; path: string }
}

/** Methods a driver may lack; sent to the UI as its capability list. */
export const OPTIONAL = [
  'line', 'wan', 'reconnect', 'wifi', 'setWifi', 'lan', 'setLan', 'setBlocked', 'setLockdown', 'setLimit',
  'blockedSites', 'setSiteBlocked', 'forwards', 'addForward', 'removeForward', 'toggles', 'setToggle',
  'changePassword', 'reboot', 'native',
] as const

export type ErrorCode =
  | 'unreachable' | 'bad_credentials' | 'locked' | 'session_busy' | 'expired' | 'cert_changed'
  | 'rejected' | 'unsupported' | 'invalid' | 'limit_reached' | 'bad_code'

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
export const isRandomMac = (mac: string) => /^.[26AE]/i.test(mac)
