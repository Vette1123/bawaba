import assert from 'node:assert/strict'
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import http from 'node:http'
import { after, beforeEach, test } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { huaweiLte, parseXml, type Xml } from '../server/drivers/huawei-lte.ts'
import { RouterError } from '../server/drivers/types.ts'

const PASSWORD = 'p<&ss1'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const b64 = (s: string) => Buffer.from(s).toString('base64')
const mac256 = (key: string | Buffer, data: string | Buffer) => createHmac('sha256', key).update(data).digest()
const out = (v: unknown, tag: string): string => Array.isArray(v) ? v.map((x) => out(x, tag)).join('')
  : `<${tag}>${v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => out(x, k)).join('') : String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</${tag}>`

type Rec = Record<string, string>
let mode: 'sha' | 'scram'
let locked: boolean
let busy: boolean
let ignoreWrites: boolean
let sessions: Map<string, { auth: boolean; tokens: Set<string>; login?: string; scram?: { first: string; server: string } }>
let store: Record<string, any>
let logins: number
let attempts: number
let password: string
let stateError: number

beforeEach(() => {
  mode = 'sha'
  locked = busy = ignoreWrites = false
  logins = attempts = stateError = 0
  password = PASSWORD
  sessions = new Map()
  store = {
    'device/information': { DeviceName: 'B535-932', SoftwareVersion: '11.0.1', SerialNumber: 'SN1', MacAddress1: 'aa:bb:cc:00:11:22', uptime: '120' },
    'monitoring/status': { ConnectionStatus: '901', CurrentNetworkTypeEx: '1011', SignalIcon: '4', RoamingStatus: '0', PrimaryDns: '10.0.0.1', SecondaryDns: '', WanIPAddress: '10.1.2.3' },
    'device/signal': { rsrp: '-95dBm', rsrq: '-11.0dB', sinr: '>=30dB', band: '3' },
    'net/current-plmn': { FullName: 'WE & Co' },
    'monitoring/traffic-statistics': { CurrentConnectTime: '60', CurrentDownload: '1000', CurrentUpload: '10' },
    'monitoring/month_statistics': { CurrentMonthDownload: '5000', CurrentMonthUpload: '50' },
    'pin/status': { SimState: '257' },
    'net/net-mode': { NetworkMode: '00', NetworkBand: '3FFFFFFF', LTEBand: '7FFFFFFFFFFFFFFF' },
    'net/net-mode-list': { AccessList: { Access: ['00', '02', '03'] } },
    'wlan/host-list': { Hosts: { Host: { MacAddress: '02:00:00:00:00:01', IpAddress: '192.0.2.10', HostName: 'phone', AssociatedTime: '33', Frequency: '5GHz' } } },
    'lan/HostInfo': { Hosts: { Host: [{ MacAddress: '02:00:00:00:00:02', IpAddress: '192.0.2.11;fe80::1', HostName: 'tv', InterfaceType: 'Ethernet', Active: '1' }] } },
    'wlan/multi-basic-settings': { Ssids: { Ssid: [
      { Index: '0', ID: 'X.Radio.1.Ssid.1.', WifiEnable: '1', WifiSsid: 'Home', WifiBroadcast: '1', WifiAuthmode: 'WPA2-PSK', WifiWpapsk: 'oldsecret' },
      { Index: '1', ID: 'X.Radio.2.Ssid.1.', WifiEnable: '1', WifiSsid: 'Home5', WifiBroadcast: '1', WifiAuthmode: 'WPA2-PSK', WifiWpapsk: '********' },
    ] } },
    'wlan/multi-macfilter-settings': { Ssids: { Ssid: [{ Index: '0', WifiMacFilterStatus: '0', WifiMacFilterMac0: 'AA:AA:AA:AA:AA:AA', wifihostname0: 'stale' }] } },
    'dhcp/settings': { DhcpIPAddress: '192.0.2.1', DhcpLanNetmask: '255.255.255.0', DhcpStatus: '1', DhcpStartIPAddress: '192.0.2.100', DhcpEndIPAddress: '192.0.2.200', DhcpLeaseTime: '86400', DnsStatus: '1', PrimaryDns: '192.0.2.1', SecondaryDns: '' },
    'security/virtual-servers': { Servers: '' },
    'security/upnp': { UpnpStatus: '1' },
    'dialup/mobile-dataswitch': { dataswitch: '1' },
    'sms/sms-list': { Count: '2', Messages: { Message: [
      { Index: '1', Smstat: '1', Phone: 'WE', Content: 'old', Date: '2026-01-01 10:00:00' },
      { Index: '2', Smstat: '0', Phone: 'WE', Content: 'عرض &amp; 😀', Date: '2026-02-01 10:00:00' },
    ] } },
  }
})

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const path = req.url!.replace('/api/', '')
    let sid = /SessionID=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? ''
    let s = sessions.get(sid)
    const headers: Record<string, string> = { 'Content-Type': 'text/xml' }
    const send = (v: unknown) => { res.writeHead(200, headers); res.end(`<?xml version="1.0" encoding="UTF-8"?>${out(v, 'response')}`) }
    const fail = (code: number) => { res.writeHead(200, headers); res.end(`<error><code>${code}</code><message></message></error>`) }
    const token = () => { const t = randomBytes(8).toString('hex'); s!.tokens.add(t); return t }
    if (path === 'webserver/SesTokInfo') {
      if (!s) { sid = randomBytes(6).toString('hex'); s = { auth: false, tokens: new Set() }; sessions.set(sid, s) }
      const t = token()
      s.login ??= t
      return send({ SesInfo: `SessionID=${sid}`, TokInfo: t })
    }
    if (path === 'device/basic_information') return send({ devicename: 'B535-932' })
    if (!s) return fail(125002)
    const data = parseXml(body).request as any
    if (req.method === 'POST') {
      const given = String(req.headers.__requestverificationtoken)
      if (!s.tokens.delete(given)) return fail(125001)
      headers.__RequestVerificationToken = token()
      s.login = given
    }
    const grant = () => { s!.auth = true; logins++; headers.__RequestVerificationToken = [token(), token(), token()].join('#') }
    if (path === 'user/state-login' && stateError) return fail(stateError)
    if (path === 'user/state-login') return send({ State: s.auth ? '0' : '-1', password_type: '4', ...(mode === 'scram' ? { extern_password_type: '1' } : {}) })
    if (path === 'user/login') {
      attempts++
      if (locked) return fail(108007)
      if (busy) return fail(108003)
      if (data.Password !== b64(sha(data.Username + b64(sha(password)) + s.login))) return fail(108006)
      grant()
      return send('OK')
    }
    if (path === 'user/challenge_login') {
      if (mode !== 'scram') return fail(100002)
      s.scram = { first: data.firstnonce, server: data.firstnonce + 'srv' }
      return send({ salt: 'ab'.repeat(16), iterations: '100', servernonce: s.scram.server })
    }
    if (path === 'user/authentication_login') {
      const { first, server } = s.scram!
      const auth = `${first},${server},${server}`
      const salted = pbkdf2Sync(PASSWORD, Buffer.from('ab'.repeat(16), 'hex'), 100, 32, 'sha256')
      // Verified the router's way: recover the client key from the proof and compare its hash with the stored one.
      const stored = createHash('sha256').update(mac256('Client Key', salted)).digest()
      const signature = mac256(auth, stored)
      const key = Buffer.from(Buffer.from(data.clientproof, 'hex').map((b, i) => b ^ signature[i]!))
      if (data.finalnonce !== server || !createHash('sha256').update(key).digest().equals(stored)) return fail(108006)
      grant()
      return send({ serversignature: mac256(auth, mac256('Server Key', salted)).toString('hex') })
    }
    if (!s.auth) return fail(100003)
    if (path === 'user/logout') { s.auth = false; return send('OK') }
    if (path === 'sms/sms-list') return send(store[path])
    if (path === 'device/control') return send('OK')
    if (!(path in store)) return fail(100002)
    if (req.method === 'POST') {
      if (!ignoreWrites) {
        const { WifiRestart: _, ...rest } = data
        // The key is never overwritten by leaving it out.
        if (path === 'wlan/multi-basic-settings') rest.Ssids.Ssid.forEach((n: Rec, i: number) => (n.WifiWpapsk ??= store[path].Ssids.Ssid[i].WifiWpapsk))
        store[path] = { ...store[path], ...rest }
      }
      return send('OK')
    }
    send(store[path])
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
after(() => server.close())

const client = () => new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as { port: number }).port })
const signedIn = async () => {
  const d = huaweiLte.create(client())
  await d.login({ username: 'admin', password: PASSWORD })
  return d
}
const code = (c: string) => (e: unknown) => e instanceof RouterError && e.code === c

test('parses without expanding anything but the standard entities', () => {
  const doc = parseXml('<!DOCTYPE x [<!ENTITY a "boom">]><response><a>&a;&amp;lt;&#65;</a><b/></response>') as { response: Record<string, Xml> }
  assert.deepEqual(doc.response, { a: '&a;&lt;A', b: '' })
})

test('signs in with both styles and maps refusals', async () => {
  for (const style of ['sha', 'scram'] as const) {
    mode = style
    await (await signedIn()).info()
    await assert.rejects(huaweiLte.create(client()).login({ username: 'admin', password: 'no' }), code('bad_credentials'))
  }
  mode = 'sha'
  locked = true
  await assert.rejects(signedIn(), code('locked'))
  locked = false
  busy = true
  await assert.rejects(signedIn(), code('session_busy'))
})

test('reads the router', async () => {
  const d = await signedIn()
  assert.equal((await d.info()).mac, 'AA:BB:CC:00:11:22')
  const devices = await d.devices()
  assert.deepEqual(devices.map((x) => [x.hostname, x.ip, x.band]), [['tv', '192.0.2.11', 'lan'], ['phone', '192.0.2.10', '5']])
  assert.deepEqual(await d.line!(), { kind: 'cellular', up: true, mode: '4G+', operator: 'WE & Co', band: 'B3', rsrpDbm: -95, rsrqDb: -11, sinrDb: 30, bars: 4 })
  assert.equal((await d.wan!()).rxBytes, 1000)
  assert.deepEqual(await d.mobile!(), { sim: 'ok', roaming: false, monthRxBytes: 5000, monthTxBytes: 50, network: 'auto', networkOptions: ['auto', '3G', '4G'] })
  const sms = await d.messages!()
  assert.deepEqual(sms.map((m) => [m.id, m.unread]), [['2', true], ['1', false]])
  assert.equal(sms[0]!.text, 'عرض &amp; 😀')
  assert.match(d.native!().cookie, /SessionID=/)
})

test('signs in again once when the session or token dies', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const d = await signedIn()
  for (const s of sessions.values()) s.tokens.clear()
  await d.setToggle!('upnp', '0')
  assert.equal(logins, 1)
  t.mock.timers.tick(121_000)
  for (const s of sessions.values()) s.auth = false
  await d.info()
  assert.equal(logins, 2)
  t.mock.timers.tick(121_000)
  sessions.clear()
  await d.setToggle!('mobile_data', '0')
  assert.equal(logins, 3)
  assert.deepEqual((await d.toggles!()).map((t) => t.value), ['0', '0'])
})

test('writes are read back', async () => {
  const d = await signedIn()
  await d.setNetwork!('4G')
  assert.equal(store['net/net-mode'].NetworkMode, '03')
  assert.equal(store['net/net-mode'].LTEBand, '7FFFFFFFFFFFFFFF')

  const wifi = await d.wifi!()
  assert.deepEqual(wifi.map((w) => [w.band, w.password]), [['2.4', 'oldsecret'], ['5', undefined]])
  // One hidden key, and writing all networks back could leave that one open.
  await assert.rejects(d.setWifi!(wifi[0]!.id, { ssid: 'x' }), code('unsupported'))
  store['wlan/multi-basic-settings'].Ssids.Ssid[1].WifiWpapsk = 'fivesecret'
  await d.setWifi!(wifi[0]!.id, { ssid: 'A<&>B', password: 'newsecret1' })
  assert.equal((await d.wifi!())[0]!.ssid, 'A<&>B')
  assert.equal(store['wlan/multi-basic-settings'].Ssids.Ssid[1].WifiWpapsk, 'fivesecret')

  await d.setLan!({ dnsAuto: false, dns: ['9.9.9.9'] })
  assert.deepEqual([(await d.lan!()).dnsAuto, (await d.lan!()).dns, store['dhcp/settings'].DhcpStartIPAddress], [false, ['9.9.9.9'], '192.0.2.100'])

  await d.setBlocked!('02:00:00:00:00:01', true, 'phone')
  assert.equal((await d.devices()).find((x) => x.hostname === 'phone')!.blocked, true)
  assert.equal(store['wlan/multi-macfilter-settings'].Ssids.Ssid.WifiMacFilterMac1, '')
  await d.setBlocked!('02:00:00:00:00:01', false, 'phone')
  assert.equal((await d.devices()).some((x) => x.blocked), false)
  await assert.rejects(d.setBlocked!('02:00:00:00:00:02', true, 'tv'), code('unsupported'))

  await d.addForward!({ name: 'web', enabled: true, protocol: 'TCP', externalStart: 8080, externalEnd: 8080, internalIp: '192.0.2.11', internalPort: 80 })
  const [f] = await d.forwards!()
  assert.equal(f!.internalPort, 80)
  await d.removeForward!(f!.id)
  assert.deepEqual(await d.forwards!(), [])

  await d.reboot!()
  ignoreWrites = true
  await assert.rejects(d.setNetwork!('auto'), code('rejected'))
  await assert.rejects(d.setToggle!('upnp', '0'), code('rejected'))
})

test('detects only this family', async () => {
  const c = client()
  const probe = (p: string) => c.request(p)
  assert.equal(await huaweiLte.detect(await probe('/api/device/basic_information'), probe), 'B535-932')
  const other = { status: 404, headers: {}, text: '<html>TP-Link</html>', raw: Buffer.alloc(0) }
  assert.equal(await huaweiLte.detect(other, async () => other), null)
})

test('a password refused on the way back in is sent once, not on every poll', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const d = await signedIn()
  t.mock.timers.tick(121_000)
  password = 'changed on the router page'
  for (const s of sessions.values()) s.auth = false
  await assert.rejects(d.devices(), code('bad_credentials'))
  await assert.rejects(d.devices(), code('expired'))
  assert.equal(attempts, 2)
})

test('a session lost right after signing in is not taken back', async () => {
  const d = await signedIn()
  for (const s of sessions.values()) s.auth = false
  await assert.rejects(d.devices(), code('session_busy'))
  assert.equal(attempts, 1)
})

test('an error from the sign-in state is not a sign-in', async () => {
  stateError = 125002
  await assert.rejects(signedIn(), code('rejected'))
})

test('writes nothing it would have to guess', async () => {
  const d = await signedIn()
  const filter = store['wlan/multi-macfilter-settings'].Ssids.Ssid[0]
  const before = JSON.stringify(store)
  await d.setBlocked!('02:00:00:00:00:01', false, 'phone')
  filter.WifiMacFilterStatus = '3'
  await assert.rejects(d.setBlocked!('02:00:00:00:00:01', true, 'phone'), code('unsupported'))
  filter.WifiMacFilterStatus = '0'
  await assert.rejects(d.setLan!({ rangeStart: '10.0.0.5' }), code('invalid'))
  assert.equal(JSON.stringify(store), before)
  delete store['net/net-mode'].LTEBand
  await assert.rejects(d.setNetwork!('4G'), code('unsupported'))
  store['dhcp/settings'] = {}
  await assert.rejects(d.setLan!({ dhcpEnabled: false }), code('unsupported'))
})

test('leaves unknown values unnamed', async () => {
  const d = await signedIn()
  store['monitoring/status'].CurrentNetworkTypeEx = '81'
  assert.equal((await d.line!()).mode, undefined)
  store['monitoring/status'].CurrentNetworkTypeEx = '111'
  assert.equal((await d.line!()).band, undefined)
  delete store['net/net-mode-list']
  assert.equal((await d.mobile!()).networkOptions, undefined)
})
