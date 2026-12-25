import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { CONFIRM, huaweiOnt, type HuaweiOnt } from '../server/drivers/huawei-ont.ts'
import type { RouterError } from '../server/drivers/types.ts'
import { fakeHuawei, PHONE, RIGHT as creds, TV } from './fake-huawei.ts'

async function fake(t: TestContext) {
  const { state, server } = fakeHuawei()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  return { router: state, driver: huaweiOnt.create(new RouterHttp('127.0.0.1', { secure: false, port })) as HuaweiOnt }
}

test('signs in', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  assert.equal(r.router.logins, 1)
})

test('a wrong password is tried once and reports the attempts left', async (t) => {
  const r = await fake(t)
  await assert.rejects(r.driver.login({ username: 'admin', password: 'nope' }), { code: 'bad_credentials', detail: { attemptsLeft: 2, counted: true } })
  assert.equal(r.router.logins, 1)
})

test('a locked router gets no password', async (t) => {
  const r = await fake(t)
  r.router.lockLeft = 55
  await assert.rejects(r.driver.login(creds), { code: 'locked', detail: { seconds: 55 } })
  assert.equal(r.router.logins, 0)
})

test('lists devices with band, signal and name', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual((await driver.devices()).map((d) => [d.mac, d.hostname, d.band, d.online, d.blocked, d.rssiDbm, d.linkMbps]), [
    [PHONE, 'phone', '5', true, false, -48, 866],
    [TV, '', 'lan', false, false, undefined, undefined],
  ])
})

test('reads the DSL line', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual(await driver.line!(), {
    kind: 'dsl', up: true, upKbps: 4999, downKbps: 39999, maxUpKbps: 6000, maxDownKbps: 52000,
    snrUpDb: 11.5, snrDownDb: 9, attenuationUpDb: 20, attenuationDownDb: 31,
  })
})

test('blocking a Wi-Fi device sends each write with that page\'s fresh token', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setBlocked!(PHONE, true, 'My <phone>')
  assert.deepEqual(r.router.writes.map((w) => [w.url.pathname.split('/').pop(), w.form.get('x.SSIDName'), w.form.get('x.DeviceName')]), [
    ['add.cgi', 'SSID-1', 'My phone'], ['add.cgi', 'SSID-5', 'My phone'], ['set.cgi', null, null],
  ])
  for (const w of r.router.writes) assert.equal(w.form.get('x.X_HW_Token'), w.issued)
  assert.equal(new Set(r.router.writes.map((w) => w.issued)).size, 3)
})

test('limiting a device sends each write with the page token', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setLimit!(PHONE, { downMbps: 5 })
  assert.deepEqual(r.router.writes.map((w) => w.form.get('y.PeakRate') ?? w.form.get('x.DestMACAddress')), ['5000000', PHONE])
  for (const w of r.router.writes) assert.equal(w.form.get('x.X_HW_Token'), w.issued)
  assert.equal((await r.driver.devices())[0]!.limitDownMbps, 5)
})

test('signing in and every read leave the router untouched', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  for (const read of ['info', 'devices', 'line', 'wan'] as const) await r.driver[read]!()
  await r.driver.logout()
  assert.deepEqual(r.router.writes, [])
})

test('never wakes a filter that would cut other people off', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  // Switched off, but set to "only these may join": turning it on would cut the whole house except the blocked phone.
  r.router.wifiFilter.allow = true
  await assert.rejects(r.driver.setBlocked!(PHONE, true, 'phone'), { code: 'rejected' })
  // Switched off with an old rule inside: turning it on would cut that device too.
  r.router.wifiFilter = { on: false, allow: false, rules: [{ path: 'wifi.9', ssid: 'SSID-1', name: 'old laptop', mac: 'AA:BB:CC:DD:EE:09' }] }
  await assert.rejects(r.driver.setBlocked!(PHONE, true, 'phone'), { code: 'rejected' })
  assert.deepEqual(r.router.writes, [])
})

test('a block that fails halfway is taken back', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.refuseWrite = 2
  await assert.rejects(r.driver.setBlocked!(PHONE, true, 'phone'), { code: 'rejected' })
  assert.deepEqual([r.router.wifiFilter.rules, r.router.wifiFilter.on], [[], false])
})

/** Long enough after signing in that a lost session is an ordinary timeout. */
const later = (t: TestContext, ms = 60_000) => t.mock.timers.enable({ apis: ['Date'], now: Date.now() + ms })

test('a dropped session signs in once, however many requests notice', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  later(t)
  r.router.kickOut()
  const got = await Promise.all([r.driver.info(), r.driver.line!(), r.driver.wan!(), r.driver.devices()])
  assert.equal(got[0].model, 'DN8245V-56')
  assert.equal(r.router.logins, 2)
})

test('steps aside for two minutes when someone else keeps taking the session', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.kickOut()
  later(t, 0)
  // The app keeps asking every 8 seconds, and that must not push the return further away.
  for (let s = 0; s < 120; s += 8) { await assert.rejects(r.driver.info(), { code: 'session_busy' }); t.mock.timers.tick(8000) }
  assert.equal(r.router.logins, 1)
  await r.driver.info()
  assert.equal(r.router.logins, 2)
})

test('a password changed elsewhere is tried once, not until the router locks', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  later(t)
  r.router.password = 'changed'
  r.router.kickOut()
  await Promise.allSettled([r.driver.info(), r.driver.line!(), r.driver.wan!()])
  await Promise.allSettled([r.driver.info(), r.driver.devices()])
  assert.deepEqual([r.router.logins, r.router.lockLeft], [2, 0])
})

test('never spends the last try before a lock on its own', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  later(t)
  r.router.kickOut()
  r.router.fails = 2
  await assert.rejects(r.driver.info(), { code: 'session_busy' })
  assert.equal(r.router.logins, 1)
})

test('a network cut during sign-in keeps the login for next time', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  later(t)
  r.router.kickOut()
  r.router.hangUp = true
  await assert.rejects(r.driver.info(), { code: 'unreachable' })
  r.router.hangUp = false
  assert.equal((await r.driver.info()).model, 'DN8245V-56')
})

test('a page this account may not open is checked twice, then left alone, and never costs a sign-in', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  later(t)
  r.router.forbidden = ['qosconfig.asp', 'html/bbsp/macfilter/macfilter.asp']
  for (let i = 0; i < 3; i++) { assert.equal((await r.driver.devices()).length, 2); t.mock.timers.tick(60_000) }
  assert.equal(r.router.logins, 1)
  assert.equal(r.router.refused, 4)
})

test('the ninth block is refused before anything is written', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.wifiFilter = { on: true, allow: false, rules: Array.from({ length: 8 }, (_, i) => ({ path: `wifi.x${i}`, ssid: 'SSID-5', name: `d${i}`, mac: `AA:BB:CC:DD:FF:0${i}` })) }
  await assert.rejects(r.driver.setBlocked!(PHONE, true, 'phone'), { code: 'limit_reached' })
  assert.deepEqual(r.router.writes, [])
})

test('unblocking removes this device only', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  const other = { path: 'wifi.keep', ssid: 'SSID-1', name: 'other', mac: 'AA:BB:CC:DD:FF:01' }
  r.router.wifiFilter = { on: true, allow: false, rules: [other] }
  await r.driver.setBlocked!(PHONE, true, 'phone')
  await r.driver.setBlocked!(PHONE, false, 'phone')
  assert.deepEqual(r.router.wifiFilter, { on: true, allow: false, rules: [other] })
})

test('two devices limited to the same speed do not share it', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setLimit!(PHONE, { downMbps: 5 })
  await r.driver.setLimit!(TV, { downMbps: 5 })
  assert.equal(new Set(r.router.qos.rules.map((x) => x.policer)).size, 2)
  // Lifting one frees its rate for the next, so rates do not pile up in the router.
  await r.driver.setLimit!(PHONE, {})
  await r.driver.setLimit!(PHONE, { downMbps: 5 })
  assert.equal(r.router.qos.policers.length, 2)
})

test('turning speed control on never caps the house, and never wakes old rules', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.qos = { on: false, up: 0, down: 0, noCeiling: false, policers: [{ id: 1, peak: 1e6 }], rules: [{ path: 'qos.old', policer: '1', src: '', dst: TV }] }
  await assert.rejects(r.driver.setLimit!(PHONE, { downMbps: 5 }), { code: 'rejected' })
  assert.deepEqual(r.router.writes, [])
  r.router.qos.rules = []
  await r.driver.setLimit!(PHONE, { downMbps: 5 })
  assert.deepEqual([r.router.qos.up, r.router.qos.down], [6000, 52000]) // the most this line can reach
})

test('a new limit that fails puts the old one back', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setLimit!(PHONE, { downMbps: 5 })
  r.router.refuseWrite = r.router.writes.length + 2 // the old rule is gone, the new rate is refused
  await assert.rejects(r.driver.setLimit!(PHONE, { downMbps: 9 }), { code: 'rejected' })
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 })
  assert.equal((await r.driver.devices()).find((d) => d.mac === PHONE)!.limitDownMbps, 5)
})

test('a restart that never reached the router is not reported as done', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.hangUp = true
  await assert.rejects(r.driver.reboot!(), { code: 'unreachable' })
})

test('a saved login refused while someone else is signed in is tried again, not thrown away', async (t) => {
  const r = await fake(t)
  r.router.held = true
  await assert.rejects(r.driver.login({ ...creds, known: true }), { code: 'session_busy' })
  await assert.rejects(r.driver.login(creds), (e: RouterError) => e.code === 'bad_credentials' && e.detail.counted === false)
  r.router.held = false
  r.router.fails = 2
  const before = r.router.logins
  await assert.rejects(r.driver.login({ ...creds, known: true }), { code: 'session_busy' }) // one try left before the lock
  assert.equal(r.router.logins, before)
})

test('one stray refusal does not close a page for good', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  const ask = r.driver.http.request.bind(r.driver.http)
  let stray = true
  r.driver.http.request = async (path, o) => {
    const reply = await ask(path, o)
    if (path.endsWith('dslinfo.asp') && stray) { stray = false; return { ...reply, status: 403 } }
    return reply
  }
  assert.equal((await r.driver.line!()).downKbps, 39999)
})

test('on firmware without a house ceiling, a limit touches that one device and nothing shared', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setLimit!(PHONE, { downMbps: 5, upMbps: 1 })
  assert.ok(r.router.writes.every((w) => !w.form.has('z.X_HW_Bandwidth')))
  await r.driver.setLimit!(PHONE, {})
  assert.deepEqual([r.router.qos.up, r.router.qos.down, r.router.qos.rules.length], [0, 0, 0])
})

CONFIRM.waitMs = 5
CONFIRM.tries = 4

test('Wi-Fi shows the two home networks and never WE\'s own hotspots', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  const [low, high, ...rest] = await r.driver.wifi()
  assert.equal(rest.length, 0)
  assert.deepEqual({ ...low, channelOptions: low!.channelOptions!.length }, {
    id: '1', band: '2.4', ssid: 'Home1', enabled: true, hidden: false, password: 'old-password', security: 'WPA2', securityOptions: ['WPA2', 'WPA/WPA2'],
    channel: 11, channelOptions: 14, width: '20', widthOptions: ['20', '20/40', '40'], powerPct: 100, maxClients: 32, wps: false,
  })
  assert.deepEqual([high!.channel, high!.width, high!.channelOptions], [60, '20/40/80', [0, 36, 40, 44, 48, 52, 56, 60, 64]])
  assert.equal(r.router.writes.length, 0)
})

test('a channel change sends the channel alone', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setWifi('5', { channel: 36 })
  assert.equal(r.router.writes.length, 1)
  const [w] = r.router.writes
  assert.deepEqual([...w!.form.keys()].sort(), ['x.X_HW_Token', 'y.AutoChannelEnable', 'y.Channel'])
  assert.match(w!.url.search, /^\?y=InternetGatewayDevice\.LANDevice\.1\.WLANConfiguration\.5&RequestFile=html\/amp\/wlanadv\/WlanAdvance\.asp$/)
  assert.deepEqual([r.router.wlan['5']!.channel, r.router.wlan['1']!.channel], ['36', '11'])
  await r.driver.setWifi('5', { channel: 0 })
  assert.equal((await r.driver.wifi())[1]!.channel, 0)
})

test('name, password, security, WPS and the device cap are saved on the network they belong to', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setWifi('1', { ssid: 'بيتنا', password: 'new&pass=word', security: 'WPA/WPA2', hidden: true, wps: true, maxClients: 20 })
  assert.equal(r.router.writes.length, 1)
  const { ssid, psk, beacon, shown, wps, max } = r.router.wlan['1']!
  assert.deepEqual([ssid, psk, beacon, shown, wps, max], ['بيتنا', 'new&pass=word', 'WPAand11i', '0', '1', '20'])
  assert.deepEqual([r.router.wlan['5']!.ssid, r.router.wlan['3']!.psk], ['Home5', 'old-password'])
})

test('switching a network on also switches the radio on when it was off', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.wlanOn = '0'; r.router.wlan['1']!.on = '0'
  assert.deepEqual((await r.driver.wifi()).map((w) => w.enabled), [false, false])
  await r.driver.setWifi('1', { enabled: true })
  assert.deepEqual((await r.driver.wifi()).map((w) => w.enabled), [true, true])
})

test('Wi-Fi changes the router cannot take are refused before anything is sent', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await assert.rejects(r.driver.setWifi('5', { channel: 149 }), { code: 'invalid' })
  await assert.rejects(r.driver.setWifi('3', { ssid: 'mine' }), { code: 'invalid' }) // WE's hotspot
  await assert.rejects(r.driver.setWifi('1', { security: 'Open' }), { code: 'invalid' })
  r.router.wlan['1']!.beacon = 'Basic'
  await assert.rejects(r.driver.setWifi('1', { password: 'long-enough' }), { code: 'invalid' })
  assert.equal(r.router.writes.length, 0)
})

test('a change the router says yes to but does not keep is reported', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.forgetful = true
  await assert.rejects(r.driver.setWifi('1', { channel: 1 }), { code: 'rejected' })
  await assert.rejects(r.driver.setLan({ dnsAuto: false, dns: ['1.1.1.1'] }), { code: 'rejected' })
  await assert.rejects(r.driver.setToggle('upnp', '1'), { code: 'rejected' })
})

test('an answer lost to the Wi-Fi restart is settled by reading back', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  r.router.dropReplyTo = 1
  await r.driver.setWifi('5', { channel: 44 })
  assert.equal(r.router.wlan['5']!.channel, '44')
  assert.equal(r.router.writes.length, 1) // never sent twice
})

test('losing the Wi-Fi that was just renamed is success, losing it before an answer is not', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  const write = r.driver.write.bind(r.driver)
  r.driver.write = async (...a) => { await write(...a); r.router.hangUp = true }
  await r.driver.setWifi('5', { ssid: 'New name' })
  r.router.hangUp = false
  r.router.dropReplyTo = 2
  r.driver.write = async (...a) => { try { await write(...a) } finally { r.router.hangUp = true } }
  await assert.rejects(r.driver.setWifi('5', { ssid: 'Another' }), { code: 'unreachable' })
})

test('DNS is set and put back without touching anything else', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  assert.deepEqual(await r.driver.lan(), {
    routerIp: '192.168.1.1', subnet: '255.255.255.0', dhcpEnabled: true, rangeStart: '192.168.1.2', rangeEnd: '192.168.1.65', leaseSec: 86400, dnsAuto: true, dns: [],
  })
  await r.driver.setLan({ dnsAuto: false, dns: ['1.1.1.3', '1.0.0.3'] })
  const [w] = r.router.writes
  assert.deepEqual([...w!.form.keys()].sort(), ['x.X_HW_Token', 'z.X_HW_DNSList'])
  assert.match(w!.url.search, /^\?z=InternetGatewayDevice\.LANDevice\.1\.LANHostConfigManagement&RequestFile=html\/bbsp\/dhcpservercfg\/dhcp2\.asp$/)
  const now = await r.driver.lan()
  assert.deepEqual([now.dnsAuto, now.dns], [false, ['1.1.1.3', '1.0.0.3']])
  await r.driver.setLan({ dnsAuto: true })
  assert.deepEqual([r.router.lan.dns, (await r.driver.lan()).dnsAuto], ['', true])
})

test('an address range outside the home network, or over the router itself, is refused', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  for (const [rangeStart, rangeEnd] of [['192.168.2.2', '192.168.2.9'], ['192.168.1.90', '192.168.1.20'], ['192.168.1.1', '192.168.1.90']]) {
    await assert.rejects(r.driver.setLan({ rangeStart, rangeEnd }), { code: 'invalid' })
  }
  assert.equal(r.router.writes.length, 0)
  await r.driver.setLan({ rangeStart: '192.168.1.10', rangeEnd: '192.168.1.250', leaseSec: 3600 })
  assert.deepEqual([r.router.lan.from, r.router.lan.to, r.router.lan.lease, r.router.lan.dns], ['192.168.1.10', '192.168.1.250', '3600', ''])
})

test('UPnP is a switch, and firmware without the page shows none', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  assert.deepEqual(await r.driver.toggles(), [{ id: 'upnp', value: '0', options: ['0', '1'] }])
  await r.driver.setToggle('upnp', '1')
  assert.equal(r.router.upnp, '1')
  r.router.forbidden = ['upnp.asp']
  assert.deepEqual(await r.driver.toggles(), [])
})

async function extras(t: TestContext) {
  const r = await fake(t)
  r.router.extras = true
  await r.driver.login(creds)
  return r
}
const rule = { name: 'camera', enabled: true, protocol: 'TCP' as const, externalStart: 8000, externalEnd: 8002, internalIp: '192.168.1.3', internalPort: 80 }

test('a port rule goes on the internet connection, is read back, and removed', async (t) => {
  const r = await extras(t)
  assert.deepEqual(await r.driver.forwards(), [])
  await r.driver.addForward(rule)
  const [got] = await r.driver.forwards()
  assert.match(got!.id, /WANDevice\.2\..*WANPPPConnection\.1\.PortMapping/)
  assert.deepEqual({ ...got, id: '' }, { ...rule, id: '' })
  assert.equal(r.router.forwards[0]!.inner, '80:82')
  await assert.rejects(r.driver.addForward(rule), { code: 'invalid' })
  await r.driver.removeForward(got!.id)
  assert.deepEqual([r.router.forwards, r.router.writes.length], [[], 2])
})

test('with no single internet connection nothing is written', async (t) => {
  const r = await extras(t)
  r.router.wans.push({ ...r.router.wans[0]!, path: 'InternetGatewayDevice.WANDevice.3.x' })
  await assert.rejects(r.driver.addForward(rule), { code: 'unsupported' })
  r.router.wans = []
  await assert.rejects(r.driver.setDmz({ enabled: true, ip: '192.168.1.3' }), { code: 'unsupported' })
  assert.equal(r.router.writes.length, 0)
})

test('DMZ and dynamic DNS are saved, and the password never comes back', async (t) => {
  const r = await extras(t)
  await assert.rejects(r.driver.setDmz({ enabled: true, ip: '192.168.9.3' }), { code: 'invalid' })
  await r.driver.setDmz({ enabled: true, ip: '192.168.1.3' })
  await r.driver.setDmz({ enabled: false, ip: '' })
  assert.deepEqual(await r.driver.dmz(), { enabled: false, ip: '192.168.1.3' })
  const d = { enabled: true, provider: 'no-ip', host: 'home.example.net', username: 'someone' }
  await r.driver.setDdns({ ...d, password: 'secret' })
  await r.driver.setDdns({ ...d, enabled: false })
  assert.deepEqual(await r.driver.ddns(), { ...d, enabled: false, providers: ['dyndns', 'dyndns-static', 'easydns', 'no-ip'] })
  assert.equal(r.router.ddns!.password, 'secret')
})

test('Wi-Fi off hours are saved once, and a router with several is left alone', async (t) => {
  const r = await extras(t)
  const h = { enabled: true, start: 60, stop: 390, days: '06' }
  await r.driver.setWifiHours(h)
  assert.deepEqual(await r.driver.wifiHours(), h)
  assert.deepEqual(r.router.hours.slots[0], ['1:0', '6:30', '6,7'])
  r.router.hours.slots[1] = ['2:0', '3:0', '1']
  const writes = r.router.writes.length
  await assert.rejects(r.driver.setWifiHours(h), { code: 'unsupported' })
  assert.equal(r.router.writes.length, writes)
})

test('every new switch changes alone and reads back', async (t) => {
  const r = await extras(t)
  const list = await r.driver.toggles()
  assert.equal(list.length, 17)
  assert.equal(r.router.writes.length, 0)
  for (const { id, value } of list) {
    const next = id === 'firewall' ? 'high' : value === '1' ? '0' : '1'
    const before = await r.driver.toggles()
    await r.driver.setToggle(id, next)
    assert.deepEqual(await r.driver.toggles(), before.map((x) => (x.id === id ? { ...x, value: next, options: x.options } : x)))
  }
})

test('a refused or forgotten write is reported, and a lost reply is settled by reading', async (t) => {
  const r = await extras(t)
  r.router.refuseWrite = 1
  await assert.rejects(r.driver.addForward(rule), { code: 'rejected' })
  r.router.forgetful = true
  await assert.rejects(r.driver.setToggle('firewall', 'off'), { code: 'rejected' })
  r.router.forgetful = false
  r.router.dropReplyTo = r.router.writes.length + 1
  await r.driver.addForward(rule)
  assert.deepEqual([r.router.forwards.length, r.router.writes.length], [1, 3])
})

test('the eight-second poll asks for nothing new', async (t) => {
  const r = await extras(t)
  await r.driver.devices(); await r.driver.wan!()
  assert.ok(r.router.reads.every((p) => !/getwanlist|portmapping|dmz|ddns|Schedule|ledcfg|firewall|alg|Dos/.test(p)))
})
