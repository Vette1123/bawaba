import type { AppState, AssistantState, DeviceView, DnsPreset, DnsResult, Finding, Health, LanSettings, LogEvent, Phone, PortForward, Scan, Schedule, Snapshot, SpeedResult, Toggle, Usage, UsageByDevice, WifiNetwork } from './api.ts'
import { ApiError } from './api.ts'

/**
 * A made-up home for the public demo, screenshots and stress tests. MACs and addresses come from ranges reserved for documentation.
 * `?demo` is a normal evening; `?demo=worst` is every ugly value at once.
 */
const q = new URLSearchParams(location.search)
const WORST = q.get('demo') === 'worst'
/** `?demo=sim` is a 4G router, `?demo=watch` is any router without its password, also as `?demo=worst&watch`. */
const SIM = q.get('demo') === 'sim' || WORST
let WATCH = q.get('demo') === 'watch' || q.has('watch')
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const start = Date.now()
const wait = (ms: number) => new Promise((r) => setTimeout(r, q.has('fast') ? ms / 20 : ms))
/** Repeatable noise, so screenshots do not change between runs. */
const noise = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
const mac = (n: number, random = false) => `${random ? '02' : '00'}:00:5E:00:53:${n.toString(16).toUpperCase().padStart(2, '0')}`

type Seed = [name: string, host: string, band: DeviceView['band'], rssi: number | undefined, mins: number, extra?: Partial<DeviceView>]
const HOME: Seed[] = [
  ['Studio MacBook', 'studio-macbook', '5', -48, 212, { isSelf: true }],
  ['Living room TV', 'BRAVIA-4K', 'lan', undefined, 96],
  ['Nour’s iPhone', 'iPhone', '5', -57, 341, { randomMac: true }],
  ['', 'Galaxy-A55', '2.4', -71, 6, { isNew: true, randomMac: true, blocked: true, blockedBy: ['door'] }],
  ['Kids’ iPad', 'iPad', '5', -63, 0, { online: true, blockedBy: ['pause'], blocked: true, pausedUntil: start + 42 * MIN, group: 'Kids', allowance: { minutes: 120, used: 78 } }],
  ['PlayStation 5', 'PS5-918', '5', -60, 58, { limitDownMbps: 25, group: 'Kids' }],
  ['Front door camera', 'ezviz-cam', '2.4', -78, 8640],
  ['Printer', 'EPSON-L3250', '2.4', -66, 2100],
  ['Work laptop', 'thinkpad-x1', '5', undefined, 0, { online: false, lastSeen: start - 9 * HOUR }],
  ['Old phone', 'redmi-9', '2.4', undefined, 0, { online: false, blocked: true, blockedBy: ['manual'], lastSeen: start - 6 * DAY }],
  ['', 'iPhone', '5', undefined, 0, { online: false, randomMac: true, stale: true, lastSeen: 0 }],
  ['', 'Galaxy-A32', '2.4', undefined, 0, { online: false, randomMac: true, stale: true, lastSeen: 0 }],
]
const UGLY: Seed[] = [
  ['Mohamed-Abdelrahman-Elsayed-Family-Living-Room-Smart-Television-4K-HDR-2026-Edition', 'x', '5', -30, 999_999, { isSelf: true }],
  ['VeryLongUnbreakableDeviceNameWithoutAnySpacesAtAll_0123456789_abcdefghij', '', '2.4', -99, 1, { isNew: true, randomMac: true }],
  ['X', 'X', 'unknown', -1, 0],
  ['', '', 'unknown', undefined, 0, { ip: '', group: 'Every_device_that_belongs_to_the_neighbours', allowance: { minutes: 1440, used: 1439 }, limitDownMbps: 999.5 }],
  ['تليفون ماما القديم اللي في أوضة النوم الكبيرة جنب الشباك', 'phone', '2.4', -88, 77, { blocked: true, blockedBy: ['schedule'], group: 'الأولاد' }],
  ['👨‍👩‍👧‍👦🏠📺', 'emoji', 'lan', undefined, 4, { isNew: true, blocked: true, blockedBy: ['door'] }],
  ['<script>alert(1)</script>', '"><img src=x>', '5', -70, 3, { blocked: true, blockedBy: ['everyone', 'manual'] }],
  ...Array.from({ length: 48 }, (_, i): Seed => [`Device ${i + 1}`, `host-${i}`, i % 2 ? '5' : '2.4', -45 - i, i * 37, { isNew: i % 9 === 0 }]),
  ...Array.from({ length: 200 }, (_, i): Seed => ['', `Galaxy-A36-5G-of-the-whole-family-${i + 1}`, '5', undefined, 0, { online: false, randomMac: true, stale: true, lastSeen: 0 }]),
]
let devices: DeviceView[] = (WORST ? UGLY : HOME).map(([name, hostname, band, rssiDbm, mins, extra], i) => ({
  mac: mac(i + 16, extra?.randomMac), ip: `192.168.1.${i + 2}`, hostname, name: name || hostname, band, online: true, blocked: false, rssiDbm, linkMbps: band === 'lan' ? 1000 : band === '5' ? 780 : 144,
  connectedSec: mins * 60, isSelf: false, randomMac: false, isNew: false, pausedUntil: null, blockedBy: [], group: null, allowance: null, firstSeen: start - (30 + i * 11) * DAY, lastSeen: start, ...extra,
}))

const caps = ['line', 'wan', 'wifi', 'setWifi', 'lan', 'setLan', 'setBlocked', 'setLimit', 'blockedSites', 'setSiteBlocked', 'forwards', 'addForward', 'removeForward', 'toggles', 'setToggle', 'changePassword', 'reconnect', 'reboot', 'wifiHours', 'setWifiHours', 'dmz', 'setDmz', 'ddns', 'setDdns', ...(SIM ? ['mobile', 'setNetwork', 'messages'] : [])]
let ticks = 0
let door: Snapshot['door'] = 'ask'
let first: Snapshot['priority'] = WORST ? { mac: mac(16), mbps: 1, until: start + 23.9 * HOUR } : null
const snapshot = (): Snapshot => {
  const n = ticks++
  const sim = { kind: 'cellular' as const, up: true, mode: '4G+', operator: WORST ? 'Vodafone Egypt Telecommunications S.A.E.' : 'Vodafone', band: 'B3 + B7', rsrpDbm: Math.round((WORST ? -121 : -93) + 5 * noise(n)), rsrqDb: -11, sinrDb: Math.round((WORST ? -6 : 11) + 5 * noise(n + 9)), bars: WORST ? 1 : 4 }
  const wave = 14 + 9 * Math.sin(n / 5) + 7 * noise(n)
  return {
    at: Date.now(), router: { id: 'demo', host: '192.168.1.1', family: WATCH ? 'any' : 'huawei-ont', model: 'DN8245V-56', name: WORST ? 'Router-in-the-hallway-behind-the-very-large-bookcase-on-the-second-floor' : 'Home' }, capabilities: WATCH ? ['wan'] : caps, door, priority: first,
    info: { vendor: 'Huawei', model: 'DN8245V-56', firmware: 'V5R021 (demo)', serial: 'DEMO0000', uptimeSec: WORST ? 40_000_000 : 11 * 86_400 + 18_000, cpuPct: 12, memPct: WORST ? 99 : 58, temperatureC: WORST ? 88 : 47 },
    devices, ...(WATCH ? {} : { line: SIM ? sim : { kind: 'dsl' as const, up: true, mode: 'VDSL2', downKbps: WORST ? 999_999 : 70_400, upKbps: 7_900, snrDownDb: WORST ? 2.1 : 9.4, snrUpDb: 8.2, attenuationDownDb: 14.5, crcDown: 12 } }),
    wan: { connected: true, type: 'PPPoE', ip: '203.0.113.24', rxBps: wave * 1e6 * (WORST ? 60 : 1), txBps: (1.4 + 1.1 * noise(n + 50)) * 1e6 },
    ...(WATCH ? { info: { vendor: '', model: '' }, wan: { connected: true }, devices: devices.map((d) => ({ ...d, band: 'unknown' as const, rssiDbm: undefined, connectedSec: undefined, limitDownMbps: undefined, blocked: false, blockedBy: [], pausedUntil: null, allowance: null })) } : {}),
    ...(WORST ? { error: { code: q.get('error') ?? 'unreachable', message: 'The router did not answer.' } } : {}),
  }
}

const slot = (at: number) => Math.floor(at / (30 * MIN))
const health = (hours: number): Health => {
  const step = (hours * HOUR) / 240
  const outs = [{ at: start - 9.2 * HOUR, minutes: 14 }, { at: start - 21 * HOUR, minutes: 6 }]
  return {
    outages: WORST ? Array.from({ length: 40 }, (_, i) => ({ at: start - (i + 1) * 0.55 * HOUR, minutes: 1 + (i % 9) * 60, ...(i ? {} : { going: true }) })) : outs.filter((o) => o.at > start - hours * HOUR),
    points: Array.from({ length: 240 }, (_, i) => {
      const at = start - (240 - i) * step
      const h = new Date(at).getHours()
      const evening = h >= 20 || h < 1 ? 34 : 0
      const dead = outs.some((o) => at < o.at && at > o.at - o.minutes * MIN)
      const net = 38 + evening + noise(slot(at)) * 26 + noise(i) * 9
      return { at, gw: 3 + noise(i + 9) * 4, net: dead ? null : WORST ? net * 40 : net, loss: dead ? 100 : 0 }
    }),
  }
}

const PRESETS: DnsPreset[] = [
  { id: 'we', name: 'WE (TE Data)', kind: 'isp', ips: ['163.121.128.134', '163.121.128.135'] }, { id: 'cloudflare', name: 'Cloudflare', kind: 'fast', ips: ['1.1.1.1', '1.0.0.1'] },
  { id: 'google', name: 'Google', kind: 'fast', ips: ['8.8.8.8', '8.8.4.4'] }, { id: 'gcore', name: 'Gcore', kind: 'fast', ips: ['95.85.95.85', '2.56.220.2'] },
  { id: 'opendns', name: 'OpenDNS', kind: 'fast', ips: ['208.67.222.222', '208.67.220.220'] }, { id: 'quad9', name: 'Quad9', kind: 'secure', ips: ['9.9.9.9', '149.112.112.112'] },
  { id: 'cloudflare-security', name: 'Cloudflare Security', kind: 'secure', ips: ['1.1.1.2', '1.0.0.2'] }, { id: 'cloudflare-family', name: 'Cloudflare Family', kind: 'family', ips: ['1.1.1.3', '1.0.0.3'] },
  { id: 'adguard-family', name: 'AdGuard Family', kind: 'family', ips: ['94.140.14.15', '94.140.15.16'] }, { id: 'controld-family', name: 'Control D Family', kind: 'family', ips: ['76.76.2.4', '76.76.10.4'] },
  { id: 'controld-ads', name: 'Control D Ads', kind: 'adblock', ips: ['76.76.2.2', '76.76.10.2'] }, { id: 'adguard', name: 'AdGuard', kind: 'adblock', ips: ['94.140.14.14', '94.140.15.15'] },
]
const TIMES: Record<string, [number | null, number, number, number]> = {
  router: [4, 61, 52, 0], we: [11, 58, 53, 0], gcore: [41, 78, 44, 0], google: [46, 72, 47, 0], cloudflare: [49, 88, 66, 0], opendns: [58, 97, 61, 4], quad9: [62, 110, 70, 0],
  'cloudflare-security': [50, 91, 66, 0], 'cloudflare-family': [51, 90, 67, 0], 'adguard-family': [83, 142, 74, 0], 'controld-family': [88, 151, 79, 0], 'controld-ads': [87, 149, 79, 0], adguard: [82, 139, 73, 8],
}
const results: DnsResult[] = [{ id: 'router', name: 'Router automatic', kind: 'isp' as const, ips: ['192.168.1.1'] }, ...PRESETS.map((p) => ({ ...p, ips: p.ips.filter((x): x is string => !!x) }))].map((p) => {
  const [c, u, k, loss] = TIMES[p.id]!
  if (WORST && p.id === 'google') return { ...p, cachedMs: null, uncachedMs: null, connectMs: null, lossPct: 100, score: null }
  return { ...p, cachedMs: c, uncachedMs: u, connectMs: k, lossPct: loss, score: Math.round((c! * 0.8 + u * 0.2 + k) * (WORST ? 60 : 1)) }
})
let dnsAt: number | null = start - 3 * HOUR

let wifi: WifiNetwork[] = [
  { id: '5', band: '5', ssid: WORST ? 'شبكة_عمارة_١٢_الدور_الرابع' : 'Lotus Home 5G', enabled: true, hidden: false, password: 'demo-password-5', security: 'WPA2/WPA3', securityOptions: ['WPA2', 'WPA2/WPA3', 'WPA3'], channel: 36, channelOptions: [0, 36, 52, 100, 149], width: '80 MHz', widthOptions: ['20 MHz', '40 MHz', '80 MHz'], powerPct: 100, maxClients: 32, wps: false },
  { id: '2', band: '2.4', ssid: 'Lotus Home', enabled: true, hidden: false, password: 'demo-password-2', security: 'WPA2', securityOptions: ['WPA2', 'WPA2/WPA3', 'WPA3'], channel: 6, channelOptions: [0, 1, 6, 11], width: '20 MHz', widthOptions: ['20 MHz', '40 MHz'], powerPct: 100, maxClients: 32, wps: true },
]
let lan: LanSettings = { routerIp: '192.168.1.1', subnet: '255.255.255.0', dhcpEnabled: true, rangeStart: '192.168.1.2', rangeEnd: '192.168.1.254', dnsAuto: false, dns: ['1.1.1.1', '1.0.0.1'] }
let toggles: Toggle[] = [{ id: 'upnp', value: '1', options: ['0', '1'] }, { id: 'remote_access', value: '0', options: ['0', '1'] }, { id: 'led', value: '1', options: ['0', '1'] }, { id: 'firewall', value: 'low', options: ['off', 'low', 'high'] },
  ...['dos_syn', 'dos_ping', 'dos_icmp_redirect', 'dos_land', 'dos_smurf', 'dos_winnuke', 'alg_ftp', 'alg_h323', 'alg_sip', 'alg_rtsp', 'alg_pptp', 'alg_ipsec'].map((id) => ({ id, value: id === 'dos_ping' ? '0' : '1', options: ['0', '1'] }))]
let forwards: PortForward[] = [{ id: '1', name: 'PlayStation', enabled: true, protocol: 'UDP', externalStart: 3478, externalEnd: 3480, internalIp: '192.168.1.7', internalPort: 3478 }]
let sites = WORST ? Array.from({ length: 24 }, (_, i) => `a-really-long-subdomain-name-number-${i}.of.some.deeply.nested.example.com`) : ['ads.example.com', 'casino.example.net']
let schedules: Schedule[] = [{ id: 1, mac: mac(20), days: '0123456', start: 22 * 60, stop: 7 * 60, enabled: 1 }]

const FIX: Finding[] = [
  { id: 'dns_faster', key: 'dns', area: 'dns', level: 'fix', data: { to: 'Router automatic', toMs: 67, fromMs: 123 }, action: { method: 'setLan', args: { dnsAuto: true }, impact: 'none' } },
  { id: 'wifi_channel', key: 'ch', area: 'wifi', level: 'fix', data: { ssid: wifi[1]!.ssid, from: 6, to: 11, neighbors: WORST ? 184 : 14 }, action: { method: 'setWifi', args: { id: '2', patch: { channel: 11 } }, impact: 'wifi' } },
  { id: 'wps_on', key: 'wps', area: 'security', level: 'fix', data: { ssid: wifi[1]!.ssid }, action: { method: 'setWifi', args: { id: '2', patch: { wps: false } }, impact: 'wifi' } },
  { id: 'new_devices', key: 'new', area: 'devices', level: 'tip', data: { count: devices.filter((d) => d.isNew).length, name: devices.find((d) => d.isNew)?.name ?? '' } },
  { id: 'upnp_on', key: 'upnp', area: 'security', level: 'tip', data: {}, action: { method: 'setToggle', args: { id: 'upnp', value: '0' }, impact: 'none' } },
]
const GOOD: Finding[] = [
  { id: 'line_good', key: 'line', area: 'line', level: 'good', data: { snr: 9.4, mbps: 70 } },
  { id: 'wifi_channel_good', key: 'ch5', area: 'wifi', level: 'good', data: { ssid: wifi[0]!.ssid, from: 36, band: '5' } },
]
const score = (f: Finding[]) => Math.max(0, 100 - f.reduce((n, x) => n + { urgent: 30, fix: 10, tip: 3, good: 0 }[x.level], 0))
const found = () => (WORST ? [{ id: 'check_offline', key: 'off', area: 'line', level: 'urgent', data: {} } as Finding, ...FIX, ...GOOD] : WATCH ? [FIX[3]!, { id: 'dns_good', key: 'dns', area: 'dns', level: 'good', data: { to: 'Router automatic', toMs: 67 } } as Finding] : [...FIX, ...GOOD])
let findings = found()
let history: AssistantState['history'] = WATCH ? [] : [{ id: 1, at: start - 2 * DAY, finding: 'remote_access_on', by: 'assistant', data: {}, result: 'applied', canUndo: true }]
let checkedAt = start - 3 * HOUR
const report = () => ({ at: checkedAt, score: score(findings), findings, dns: results })

const app: AppState = {
  phone: null, locked: q.get('screen') === 'lock', active: ['connect', 'missing', 'signing', 'refused', 'unsure', 'routers'].includes(q.get('screen') ?? '') ? null : 'demo',
  auto: q.get('screen') === 'signing' ? { id: 'demo', trying: true } : q.get('screen') === 'refused' ? { id: 'demo', trying: false, code: 'session_busy' } : q.get('screen') === 'unsure' ? { id: 'demo', trying: false, code: 'unsure' } : null, gateway: '192.168.1.1', nativeKey: '', routers: ['connect', 'missing'].includes(q.get('screen') ?? '') ? [] : [
    { id: 'demo', host: '192.168.1.1', family: WATCH ? 'any' : 'huawei-ont', model: 'DN8245V-56', name: WORST ? 'Router-in-the-hallway-behind-the-very-large-bookcase-on-the-second-floor' : 'Home', username: 'admin', last_used: start - HOUR, here: true, saved: true, refused: false, unsupported: q.has('unsupported') },
    { id: 'shop', host: '192.168.1.1', family: 'zte', model: 'ZXHN H188A', name: WORST ? 'Router-in-the-hallway-behind-the-very-large-bookcase' : 'Shop', username: 'admin', last_used: start - 3 * DAY, here: false, saved: true, refused: WORST },
    { id: 'family', host: '192.168.8.1', family: 'huawei-lte', model: 'B315s-608', name: WORST ? null : 'Family house', username: 'admin', last_used: start - 20 * DAY, here: false, saved: false, refused: false },
  ],
  supported: [{ id: 'huawei-ont', models: ['DN8245V-56'] }],
  settings: { notifications: true, appLock: false, dnsFilters: [], autopilot: { on: q.get('screen') !== 'onboarding', dns: true, wifi: true, security: true, restart: false, quietStart: 3, quietEnd: 6 }, customDns: [], watch: true, onboarded: q.get('screen') !== 'onboarding', ai: 'read', isp: 'we', atLogin: false, root: '~/bawaba' },
}

const e = (h: number, kind: string, data: LogEvent['data'] = {}): LogEvent => ({ id: Math.round(h * 1000), at: start - h * HOUR, kind, data })
let events: LogEvent[] = [
  e(0.1, 'device_joined', { name: 'Galaxy-A55' }), e(0.3, 'paused', { name: 'Kids’ iPad', minutes: 60 }), e(3, 'ai', { tool: 'apply_recommendation' }), e(8.97, 'internet_up', { minutes: 14 }), e(9.2, 'internet_down'),
  e(20.9, 'internet_up', { minutes: 6 }), e(21, 'internet_down'), e(26, 'schedule_off', { name: 'Kids’ iPad' }), e(35, 'schedule_on', { name: 'Kids’ iPad' }), e(48, 'setToggle', { id: 'remote_access', by: 'assistant' }), e(144, 'blocked', { name: 'Old phone' }), e(160, 'connected', { model: 'DN8245V-56' }),
]
const usage = (days: number, one?: string): Usage => {
  const d = new Date(start); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - days + 1)
  const rows: Usage['rows'] = []
  for (let at = d.getTime(); at <= start; at += HOUR) {
    const h = new Date(at).getHours(), busy = h >= 19 ? 1.7 : h >= 8 ? 0.7 : 0.08, n = at / HOUR
    rows.push(one ? { hour: Math.floor(n), rx: 0, tx: 0, online_sec: noise(n + one.length) < 0.2 + busy / 3 ? 3400 * noise(n + 3) : 0 } : { hour: Math.floor(n), rx: busy * (0.35 + noise(n)) * 6.5e8 * (WORST ? 900 : 1), tx: busy * (0.3 + noise(n + 7)) * 6e7, online_sec: 3600 })
  }
  return { from: d.getTime(), days, rows }
}
const speed: SpeedResult[] = [5, 29, 77].map((h, i) => ({ at: start - h * HOUR, downMbps: 63.4 - i * 4, upMbps: 7.1 + i * 0.2, idleMs: 41, jitterMs: 3, loadedMs: 92 + i * 9, grade: 'B', usedMb: 71 }))
const scan: Scan = {
  near: [], own: { rssi: -48, noise: -92, linkMbps: 780, channel: 36, band: '5', widthMhz: 80, quality: 93 },
  best24: [{ channel: 11, neighbors: 4, load: 61 }, { channel: 1, neighbors: 9, load: 148 }, { channel: 6, neighbors: 14, load: 227 }],
  best5: [{ channel: 36, neighbors: 2, load: 38 }, { channel: 149, neighbors: 3, load: 70 }, { channel: 100, neighbors: 4, load: 81 }, { channel: 52, neighbors: 6, load: 122 }],
}

let phoneAccess = true
let push: ((type: never, data: never) => void) | null = null
const send = (type: string, data: unknown) => push?.(type as never, data as never)
const edit = (m: string, p: Partial<DeviceView>) => { devices = devices.map((d) => (d.mac === m ? { ...d, ...p } : d)); send('snapshot', snapshot()) }
const log = (kind: string, data: LogEvent['data'] = {}) => { events = [{ id: Date.now(), at: Date.now(), kind, data }, ...events] }
const nameOf = (m: string) => devices.find((d) => d.mac === m)?.name ?? m
const drop = (key: string) => { findings = findings.filter((f) => f.key !== key); send('report', report()) }

// eslint-disable-next-line -- made-up requests answered by made-up data
type Body = any
let wifiHours = { enabled: false, start: 60, stop: 360, days: '0123456' }
let dmz = { enabled: false, ip: '' }
let ddns = { enabled: false, provider: '', host: '', username: '', providers: ['dyndns', 'easydns', 'no-ip'] }
let mobile = { sim: 'ok' as const, roaming: false, monthRxBytes: 87.4e9, monthTxBytes: 6.1e9, network: 'auto', networkOptions: ['auto', '4G', '3G'] }
const messages = [
  { id: '2', from: 'Vodafone', text: 'باقي 42 جيجا من باقتك. الباقة بتتجدد يوم 1.', at: start - 5 * HOUR, unread: true },
  { id: '1', from: WORST ? '+201000000000000000000' : '888', text: WORST ? `Your bundle was renewed. ${'https://example.com/a-very-long-link-without-any-spaces-at-all'.repeat(3)}` : 'Your 140 GB bundle was renewed. Enjoy.', at: start - 9 * DAY, unread: false },
]
const calls: Record<string, (a: Body) => unknown> = {
  line: () => snapshot().line, mobile: () => mobile, messages: () => messages, setNetwork: (a) => { mobile = { ...mobile, network: a.network } },
  wifiHours: () => wifiHours, setWifiHours: (a) => { wifiHours = a }, dmz: () => dmz, setDmz: (a) => { dmz = a }, ddns: () => ddns, setDdns: ({ password: _p, ...a }) => { ddns = a },
  wifi: () => wifi, lan: () => lan, toggles: () => toggles, forwards: () => forwards, blockedSites: () => sites,
  setWifi: (a) => { wifi = wifi.map((w) => (w.id === a.id ? { ...w, ...(a.patch as object) } : w)) },
  setLan: (a) => { lan = { ...lan, ...(a as object) }; drop('dns') },
  setLimit: (a) => edit(a.mac, { limitDownMbps: a.downMbps, limitUpMbps: a.upMbps }),
  setToggle: (a) => { toggles = toggles.map((x) => (x.id === a.id ? { ...x, value: a.value } : x)) },
  setSiteBlocked: (a) => { sites = a.blocked ? [...sites, a.site] : sites.filter((s) => s !== a.site) },
  addForward: (a) => { forwards = [...forwards, { externalEnd: a.externalStart, enabled: true, ...(a as object), id: String(Date.now()) } as unknown as PortForward] },
  removeForward: (a) => { forwards = forwards.filter((f) => f.id !== a.id) },
}

let macDns: string[] = WORST ? ['2606:4700:4700:0000:0000:0000:0000:1111', '2606:4700:4700:0000:0000:0000:0000:1001'] : []
const routes: Record<string, (b: Body, p: URLSearchParams) => unknown> = {
  'GET /state': () => { if (q.get('screen') === 'pair') throw new ApiError('unpaired', ''); return { ...app, settings: { ...app.settings } } },
  'POST /identify': () => wait(500).then(() => { if (q.get('screen') === 'missing') throw new ApiError('unreachable', ''); return { family: q.has('unsupported') ? 'any' : 'huawei-ont', model: 'DN8245V-56' } }),
  'POST /connect': (b) => wait(700).then(() => {
    if (!b.watch && !WATCH) throw new ApiError('bad_credentials', '', { attemptsLeft: 2 })
    WATCH = !!b.watch
    const here = { id: 'demo', host: '192.168.1.1', family: WATCH ? 'any' : 'huawei-ont', model: 'DN8245V-56', name: (b.name as string) || null, username: 'admin', last_used: Date.now(), here: true, saved: true, refused: false }
    app.routers = [here, ...app.routers.filter((r) => r.id !== 'demo')]
    app.active = 'demo'; findings = found(); send('snapshot', snapshot()); send('report', report())
  }),
  'POST /connect-saved': (b) => wait(700).then(() => {
    const r = app.routers.find((x) => x.id === b.id)
    if (r?.here) app.active = 'demo'
    else throw new ApiError('elsewhere', '', { name: r?.name ?? r?.model ?? '' })
  }),
  'POST /router/rename': (b) => { app.routers = app.routers.map((r) => (r.id === b.id ? { ...r, name: b.name || null } : r)) },
  'POST /router/login': () => wait(900).then(() => ({ username: 'admin', password: 'demo-password' })),
  'POST /forget': (b) => { app.routers = app.routers.filter((r) => r.id !== b.id); if (b.id === app.active) app.active = null },
  'GET /mac-dns': () => ({ service: 'Wi-Fi', servers: macDns }),
  'POST /mac-dns': (b) => { macDns = b.ips; return { service: 'Wi-Fi', servers: macDns } },
  'POST /unlock': () => { app.locked = false },
  'POST /disconnect': () => { app.active = null; return { left: WORST ? devices.slice(0, 3).map((d) => d.name) : [] } },
  'POST /call': async (b) => { await wait(350); const f = calls[b.method as string]; if (f && /^(set|add|remove)/.test(b.method)) log(b.method, { ...(b.args as object) }); return f?.((b.args ?? {}) as Body) ?? { ok: true } },
  'POST /device/block': (b) => { log(b.on ? 'blocked' : 'unblocked', { name: nameOf(b.mac) }); edit(b.mac, { blocked: !!b.on, blockedBy: b.on ? ['manual'] : [], pausedUntil: null }) },
  'POST /device/pause': (b) => { log('paused', { name: nameOf(b.mac), minutes: b.minutes }); edit(b.mac, { blocked: true, blockedBy: ['pause'], pausedUntil: Date.now() + Number(b.minutes) * MIN }) },
  'POST /device/kick': (b) => { log('kicked', { name: nameOf(b.mac) }); edit(b.mac, { blocked: true, blockedBy: ['kick'], pausedUntil: null }); setTimeout(() => edit(b.mac, { blocked: false, blockedBy: [] }), MIN) },
  'POST /device/group': (b) => edit(b.mac, { group: b.group || null }),
  'POST /device/allowance': (b) => edit(b.mac, { allowance: b.minutes ? { minutes: b.minutes, used: 42 } : null }),
  'POST /device/extra-time': (b) => { const a = devices.find((d) => d.mac === b.mac)?.allowance; if (a) edit(b.mac, { allowance: { ...a, minutes: a.minutes + b.minutes } }) },
  'POST /device/priority': (b) => { first = b.mac ? { mac: b.mac, mbps: b.mbps, until: Date.now() + b.minutes * MIN } : null; send('snapshot', snapshot()) },
  'POST /door': (b) => { door = b.mode; send('snapshot', snapshot()) },
  'GET /phone': () => ({ on: phoneAccess, name: 'https://studio-macbook.local:4457', ip: 'https://192.168.1.2:4457', tail: null, port: 4455, phones: [{ id: 1, name: WORST ? 'Mohamed-Abdelrahman-Elsayed-iPhone-17-Pro-Max' : 'Nour’s iPhone', paired: start - DAY, last_seen: start - 2 * MIN }] }),
  'POST /phone': (b, p) => { phoneAccess = !!b.on; return routes['GET /phone']!(b, p) },
  'POST /phone/code': () => ({ code: 'DEMX4K7P', until: Date.now() + 10 * MIN }),
  'POST /device/everyone': (b) => { devices = devices.map((d) => (d.isSelf ? d : { ...d, blocked: !!b.on, blockedBy: b.on ? ['everyone'] : [] })); log(b.on ? 'everyone_cut' : 'everyone_restored'); send('snapshot', snapshot()) },
  'POST /device/rename': (b) => edit(b.mac, { name: b.name || nameOf(b.mac), isNew: false }),
  'POST /device/seen': (b) => { devices = devices.map((d) => (b.mac && d.mac !== b.mac ? d : { ...d, isNew: false, blockedBy: d.blockedBy.filter((x) => x !== 'door'), blocked: d.blockedBy.some((x) => x !== 'door') })); send('snapshot', snapshot()) },
  'GET /schedules': () => schedules,
  'POST /schedule': (b) => { schedules = [...schedules, { ...(b as object), id: Date.now(), enabled: 1 } as unknown as Schedule] },
  'POST /schedule/toggle': (b) => { schedules = schedules.map((s) => (s.id === b.id ? { ...s, enabled: Number(!!b.on) } : s)) },
  'POST /schedule/delete': (b) => { schedules = schedules.filter((s) => s.id !== b.id) },
  'GET /usage': (_, p) => usage(Number(p.get('days')), p.get('mac') ?? undefined),
  'GET /usage/devices': (_, p): UsageByDevice[] => devices.map((d, i) => ({ mac: d.mac, name: d.name, rx: 0, tx: 0, online_sec: Number(p.get('days')) * 3600 * (22 * noise(i + 4) + 1) })),
  'GET /health': (_, p) => health(Number(p.get('hours'))),
  'GET /events': () => events,
  'POST /events/clear': () => { events = [] },
  'GET /assistant': (): AssistantState => ({ report: q.get('screen') === 'fresh' ? null : report(), history, autopilot: app.settings.autopilot }),
  'POST /assistant/check': async () => {
    for (const step of ['line', 'wifi', 'settings', 'dns', 'internet']) { send('checkup', { step }); await wait(900) }
    send('checkup', { step: null }); checkedAt = Date.now(); return report()
  },
  'POST /assistant/apply': async (b) => {
    const f = findings.find((x) => x.key === b.key)!
    await wait(1400); calls[f.action!.method]?.(f.action!.args as Body)
    history = [{ id: Date.now(), at: Date.now(), finding: f.id, by: 'user', data: f.data as never, result: 'applied', canUndo: true }, ...history]
    drop(b.key); return { result: 'applied' }
  },
  'POST /assistant/undo': (b) => { history = history.map((h) => (h.id === b.id ? { ...h, result: 'undone', canUndo: false } : h)) },
  'POST /assistant/dismiss': (b) => drop(b.key),
  'POST /settings': (b) => { const { autopilot, ...rest } = b as unknown as Partial<AppState['settings']>; Object.assign(app.settings, rest); if (autopilot) app.settings.autopilot = { ...app.settings.autopilot, ...autopilot } },
  'POST /settings/app-lock': (b) => { app.settings.appLock = !!b.on },
  'GET /report': () => ({ text: 'Bawaba network report (demo)\nLine: 70/7.9 Mbps, noise margin 9.4 dB\nHealth: 64 of 100' }),
  'GET /dns': () => ({ presets: PRESETS, last: dnsAt ? { at: dnsAt, data: results } : null }),
  'POST /dns/test': async () => { for (const [i, result] of results.entries()) { await wait(420); send('dns', { result, done: i + 1, total: results.length }) } dnsAt = Date.now(); return results },
  'POST /tools/lookup': (b) => ({ ms: 41, a: [{ address: '192.0.2.10', ttl: 300 }], aaaa: ['2001:db8::10'], mx: null, ns: [`ns1.${b.host}`], txt: null }),
  'POST /tools/check': async () => { await wait(1600); const p = (avgMs: number) => ({ sent: 10, lossPct: 0, minMs: avgMs - 2, avgMs, maxMs: avgMs + 6, jitterMs: 2 }); return { gateway: p(4), internet: p(46), verdict: 'excellent' } },
  'POST /tools/trace': () => [['192.168.1.1', 4], ['198.51.100.1', 21], [null, null], ['198.51.100.77', 38], ['192.0.2.10', 45]].map(([ip, ms], i) => ({ hop: i + 1, ip, ms })),
  'POST /tools/mtu': () => 1492,
  'GET /tools/public-ip': () => ({ ip: '203.0.113.24', country: 'EG', edge: 'CAI' }),
  'GET /tools/signal': () => { const rssi = -52 - Math.round(16 * Math.abs(Math.sin(Date.now() / 6000))); return { ...scan.own, rssi, quality: Math.round(((rssi + 90) / 45) * 100) } },
  'POST /tools/scan': () => wait(900).then(() => scan),
  'GET /speed': () => speed,
  'POST /speed': async () => {
    send('speed', { phase: 'latency' }); await wait(700)
    for (let i = 1; i <= 12; i++) { send('speed', { phase: 'download', mbps: 64 * (1 - 0.6 ** i) }); await wait(220) }
    for (let i = 1; i <= 8; i++) { send('speed', { phase: 'upload', mbps: 7.3 * (1 - 0.6 ** i) }); await wait(220) }
    const r: SpeedResult = { at: Date.now(), downMbps: 64.2, upMbps: 7.3, idleMs: 40, jitterMs: 3, loadedMs: 88, grade: 'B', usedMb: 72 }
    speed.unshift(r); return r
  },
}

export async function demoRequest(method: string, path: string, body?: unknown): Promise<unknown> {
  const url = new URL(path, 'http://demo')
  const f = routes[`${method} ${url.pathname}`]
  if (!f) return { ok: true }
  await wait(60)
  return structuredClone((await f((body ?? {}) as Body, url.searchParams)) ?? { ok: true })
}

/** The app's own screens with made-up answers: ?phone=wifi, ?phone=network, or ?phone=off for a phone that allows nothing. */
export function demoPhone(on: (type: never, data: never) => void) {
  const p = q.get('phone'), ok = p !== 'off'
  const phone: Phone = { version: '1.0.0', wifi: p !== 'wifi', network: p !== 'network', alerts: ok, location: ok, battery: ok, store: false }
  on('phone' as never, phone as never)
  if (!ok) on('fresh' as never, '1.1.0' as never)
}

export function demoStream(on: (type: never, data: never) => void) {
  push = on
  ticks = 0
  for (let i = 0; i < 60; i++) send('snapshot', { ...snapshot(), at: Date.now() - (60 - i) * 2000 })
  send('online', true)
  const id = setInterval(() => send('snapshot', snapshot()), 2000)
  return () => { clearInterval(id); push = null }
}
