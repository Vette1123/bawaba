import http from 'node:http'

/**
 * A stand-in for WE's Huawei DN8245V-56. It keeps the rules that make the real one easy to upset: one admin session,
 * a lock after three wrong passwords, write tokens that work once, and filters that can sit switched off with rules inside.
 * Page layouts, the blank rows in them and the factory settings were read off a real one (V500R022C10SPC205, 25 Dec 2026).
 */
export const PHONE = 'AA:BB:CC:DD:EE:01', TV = 'AA:BB:CC:DD:EE:02'
export const RIGHT = { username: 'admin', password: 'right-pass' }

export interface Fake {
  lockLeft: number
  fails: number
  wifiFilter: { on: boolean; allow: boolean; rules: { path: string; ssid: string; name: string; mac: string }[] }
  lanFilter: { on: boolean; allow: boolean; rules: { path: string; name: string; mac: string }[] }
  qos: { on: boolean; up: number; down: number; noCeiling: boolean; policers: { id: number; peak: number }[]; rules: { path: string; policer: string; src: string; dst: string }[] }
  devices: { mac: string; ip: string; port: string; online: boolean; name: string }[]
  /** Everything that reached the router except its landing page and sign-in. */
  reads: string[]
  writes: { verb: string; url: URL; form: URLSearchParams; issued: string }[]
  logins: number
  /** The router forgets the session, as it does when someone else signs in. */
  kickOut(): void
  /** Do the write with this number, then hang up without answering. */
  dropReplyTo: number
  /** Refuse the write with this number (1 is the first). */
  refuseWrite: number
  delayMs: number
  password: string
  /** Drop every connection, as when the Wi-Fi restarts. */
  hangUp: boolean
  /** Pages this account may not open: 403 with a good session too. */
  forbidden: string[]
  refused: number
  /** Pages that answer 503 for now. */
  broken: string[]
  /** Another admin is signed in: every sign-in is refused and none counts as a miss. */
  held: boolean
}

const obj = (ctor: string, ...args: (string | number)[]) => `new ${ctor}(${args.map((a) => JSON.stringify(String(a))).join(',')}),`

export function fakeHuawei(): { state: Fake; server: http.Server } {
  let sid = ''
  let n = 0
  const tokens = new Map<string, string>()
  const s: Fake = {
    lockLeft: 0, fails: 0, logins: 0, reads: [], writes: [], refuseWrite: 0, dropReplyTo: 0, delayMs: 0, password: RIGHT.password, hangUp: false, forbidden: [], refused: 0, broken: [], held: false, kickOut: () => { sid = '' },
    wifiFilter: { on: false, allow: false, rules: [] },
    lanFilter: { on: false, allow: false, rules: [] },
    qos: { on: true, up: 0, down: 0, noCeiling: true, policers: [], rules: [] },
    devices: [
      { mac: PHONE, ip: '192.168.1.2', port: 'SSID5', online: true, name: 'phone' },
      { mac: TV, ip: '192.168.1.3', port: 'LAN1', online: false, name: '--' },
    ],
  }
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    if (s.hangUp) return void req.socket.destroy()
    if (s.delayMs) await new Promise((r) => setTimeout(r, s.delayMs))
    const url = new URL(req.url!, 'http://x')
    const f = new URLSearchParams(body)
    const path = url.pathname.slice(1)
    if (path === '') return res.end(`<script>function GetRandCnt(){} var ProductName = 'DN8245V-56'; var LockLeftTime = '${s.lockLeft}'; var errloginlockNum = '3'; var LoginTimes = '${s.fails}';</script>`)
    if (path === 'asp/GetRandCount.asp') return res.end('\uFEFFfeedface')
    if (path === 'login.cgi') {
      s.logins++
      if (s.held) return res.end('')
      if (f.get('PassWord') === Buffer.from(s.password).toString('base64') && f.get('x.X_HW_Token') === 'feedface') {
        sid = `s${++n}`
        res.setHeader('Set-Cookie', `Cookie=sid=${sid}:Language:english:id=1;path=/`)
      } else if (++s.fails >= 3) s.lockLeft = 60
      return res.end('')
    }
    if (!sid || !(req.headers.cookie ?? '').includes(`sid=${sid}:`)) { res.statusCode = 403; return res.end("<title>Waiting...</title><script>var pageName = '/'; top.location.replace(pageName);</script>") }
    if (path === 'logout.cgi') { sid = ''; return res.end('') }
    if (path.endsWith('.cgi')) {
      const page = url.searchParams.get('RequestFile')!
      s.writes.push({ verb: path.split('/').pop()!.replace('.cgi', ''), url, form: f, issued: tokens.get(page)! })
      if (f.get('x.X_HW_Token') !== tokens.get(page) || s.writes.length === s.refuseWrite) { res.statusCode = 403; return res.end('') }
      tokens.delete(page)
      const x = url.searchParams.get('x') ?? ''
      if (path.endsWith('del.cgi')) {
        const gone = (r: { path: string }) => !f.has(r.path)
        s.wifiFilter.rules = s.wifiFilter.rules.filter(gone)
        s.lanFilter.rules = s.lanFilter.rules.filter(gone)
        s.qos.rules = s.qos.rules.filter(gone)
      }
      if (path.endsWith('add.cgi') && x.endsWith('.WLANMacFilter')) s.wifiFilter.rules.push({ path: `wifi.${++n}`, ssid: f.get('x.SSIDName')!, name: f.get('x.DeviceName')!, mac: f.get('x.SourceMACAddress')! })
      if (path.endsWith('add.cgi') && x.endsWith('.MacFilter')) s.lanFilter.rules.push({ path: `lan.${++n}`, name: f.get('x.DeviceAlias')!, mac: f.get('x.SourceMACAddress')! })
      if (f.has('x.WlanMacFilterRight')) s.wifiFilter.on = f.get('x.WlanMacFilterRight') === '1'
      if (f.has('x.MacFilterRight')) s.lanFilter.on = f.get('x.MacFilterRight') === '1'
      if (f.has('z.X_HW_Bandwidth')) { s.qos.on = true; s.qos.up = Number(f.get('z.X_HW_Bandwidth')); s.qos.down = Number(f.get('z.X_HW_Down_Bandwidth')) }
      if (f.has('y.PeakRate')) s.qos.policers.push({ id: ++n, peak: Number(f.get('y.PeakRate')) })
      if (f.has('x.ClassPolicer')) s.qos.rules.push({ path: `qos.${++n}`, policer: f.get('x.ClassPolicer')!, src: f.get('x.SourceMACAddress')!, dst: f.get('x.DestMACAddress')! })
      if (s.writes.length === s.dropReplyTo) return void req.socket.destroy()
      return res.end('ok')
    }
    if (s.forbidden.some((x) => path.endsWith(x))) { s.refused++; res.statusCode = 403; return res.end('') }
    if (s.broken.some((x) => path.endsWith(x))) { res.statusCode = 503; return res.end('busy') }
    s.reads.push(path)
    const token = (++n).toString(16).padStart(32, '0')
    tokens.set(path, token)
    const hidden = `<input type="hidden" id="hwonttoken" value="${token}">`
    const filter = (x: { on: boolean; allow: boolean }) => `var enableFilter = '${x.on ? 1 : 0}'; var Mode = '${x.allow ? 1 : 0}';`
    if (path.endsWith('GetLanUserDevInfo.asp')) return res.end(s.devices.map((d, i) => obj('USERDevice', `d${i}`, d.ip, d.mac.toLowerCase(), d.port, '', '', d.online ? 'Online' : 'Offline', '', '', d.name)).join(''))
    if (path.endsWith('getassociateddeviceinfo.asp')) return res.end(obj('stAssociatedDevice', 'IGD.LANDevice.1.WLANConfiguration.5.AssociatedDevice.1', PHONE, '60', '-', '866', '-48'))
    if (path.endsWith('wlanmacfilter.asp')) return res.end(filter(s.wifiFilter) + s.wifiFilter.rules.map((r) => obj('stMacFilter', r.path, r.ssid, r.name, r.mac)).join('') + hidden)
    if (path.endsWith('macfilter.asp')) return res.end(filter(s.lanFilter) + s.lanFilter.rules.map((r) => obj('stMacFilter', r.path, r.mac, r.name)).join('') + 'function f(){ return new stMacFilter("","","") }' + hidden)
    if (path.endsWith('qosconfig.asp')) {
      return res.end(`var QosBandLimitFlag = '${s.qos.noCeiling ? 1 : 0}';` + obj('QosSmartEnableInfo', 'q', s.qos.on ? '1' : '0', s.qos.up, s.qos.down)
        + s.qos.policers.map((p) => obj('QosSmartRateItem', `IGD.QueueManagement.Policer.${p.id}`, '', p.peak, '1')).join('')
        + 'function f(){ return [new QosSmartRateItem("","",""), new QosSmartItem(' + Array(19).fill('""').join() + ')] }'
        + ['ALLLAN', ...[1, 3, 4, 5, 7, 8].map((i) => `IGD.LANDevice.1.WLANConfiguration.${i}`)].map((on, i) => obj('QosSmartItem', `IGD.QueueManagement.Classification.${i + 1}`, 'inbound', on, '', '', '', '', ...Array(8).fill('-1'), '1', '-1', '', '')).join('')
        + s.qos.rules.map((r) => obj('QosSmartItem', r.path, ...Array(15).fill(''), r.policer, r.src, r.dst)).join('') + hidden)
    }
    if (path.endsWith('dslinfo.asp')) {
      return res.end('function DSLInfo(domain,Status,UpstreamCurrRate,DownstreamCurrRate,UpstreamMaxRate,DownstreamMaxRate,UpstreamNoiseMargin,DownstreamNoiseMargin,StandardUsed,ModulationType,UpstreamAttenuation,DownstreamAttenuation,UpstreamPower,DownstreamPower){}'
        + obj('DSLInfo', 'd', 'Up', '4999', '39999', '6000', '52000', '115', '90', 'G.993.2_Annex_B', 'VDSL2', '200', '310', '79', '145'))
    }
    if (path.endsWith('deviceinfo.asp')) return res.end(`${obj('stDeviceInfo', 'i', 'SERIAL', 'HW1', 'V5R019', 'DN8245V-56', '', '', 'AA:BB:CC:00:00:01')} var cpuUsed = '12%'; var memUsed = '44%'; var dev_uptime = '3600';`)
    if (path.endsWith('waninfo_tedata.asp')) return res.end(obj('WANStats', 'w', '', 1000 * ++n, '', '', '', 9000 * n))
    if (path.endsWith('GetRandToken.asp')) return res.end(token)
    res.statusCode = 404
    res.end('')
  })
  return { state: s, server }
}
