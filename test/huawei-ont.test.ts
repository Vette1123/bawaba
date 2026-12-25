import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { huaweiOnt, type HuaweiOnt } from '../server/drivers/huawei-ont.ts'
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
