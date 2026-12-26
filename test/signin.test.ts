import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { huaweiOnt, type HuaweiOnt } from '../server/drivers/huawei-ont.ts'
import { fakeHuawei, PHONE, RIGHT, TV } from './fake-huawei.ts'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
const access = await import('../server/access.ts')
const { call } = await import('../server/calls.ts')
const { db, setting } = await import('../server/db.ts')
const { api } = await import('../server/api.ts')
const { ipMac, RouterError } = await import('../server/drivers/types.ts')
const { cameBack, findSelf, isStale, pinFor, runJobs, sameRouter, savedRouters, selfMacs, session, wake, watchedBefore } = await import('../server/session.ts')
const { autoSignIn } = await import('../server/autosign.ts')
const { ownIps } = await import('../server/os.ts')
const { dnsFilters } = await import('../server/assistant.ts')
const post = (path: string, body = {}) => (api[`POST ${path}`] as (a: object, who: object) => Promise<unknown>)(body, {})
const more = (...ends: string[]) => ends.map((x) => ({ mac: `AA:BB:CC:DD:EE:${x}`, ip: `192.168.1.1${x}`, port: 'SSID5', online: true, name: `d${x}` }))

/** The whole server above a fake DN8245V-56: real driver, real records, real timers. */
async function home(t: TestContext) {
  for (const x of ['blocks', 'schedules', 'allowances', 'passes', 'usage', 'devices', 'settings', 'events']) db.exec(`DELETE FROM ${x}`)
  setting.set('notifications', false)
  const { state: router, server } = fakeHuawei()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const driver = huaweiOnt.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as { port: number }).port })) as HuaweiOnt
  await driver.login(RIGHT)
  session.driver = driver
  session.router = { id: 'r', host: '127.0.0.1', family: 'huawei-ont', model: 'DN8245V-56', name: null, pin: null, username: null, last_used: 0 }
  t.after(() => { session.driver = null; session.router = null; session.snapshot = null; server.close() })
  const round = async () => { await session.poll(); await runJobs() }
  await round()
  const pass = (ms: number) => { t.mock.timers.reset(); t.mock.timers.enable({ apis: ['Date'], now: Date.now() + ms }) }
  return { router, driver, round, pass }
}
const offline = (r: { wifiFilter: { rules: { mac: string }[] }; lanFilter: { rules: { mac: string }[] } }) => [...new Set([...r.wifiFilter.rules, ...r.lanFilter.rules].map((x) => x.mac))].sort()

test('signing in and leaving the app open changes nothing on the router', async (t) => {
  const { router, round } = await home(t)
  const as = () => JSON.stringify([router.wifiFilter, router.lanFilter, router.qos])
  const before = as()
  for (let i = 0; i < 12; i++) await round()
  await access.leave(async () => {})
  await session.disconnect()
  assert.deepEqual(router.writes, [])
  assert.equal(as(), before)
  assert.equal(router.logins, 1)
})

test('the device Bawaba runs on goes by its own name until its owner picks one', async (t) => {
  const { router, round } = await home(t)
  const mac = 'AA:BB:CC:DD:EE:0B', mine = () => session.snapshot!.devices.find((d) => d.mac === mac)!
  router.devices.push({ mac, ip: [...ownIps()].find((ip) => /^\d+\./.test(ip) && ip !== '127.0.0.1')!, port: 'SSID5', online: true, name: '--' })
  await round()
  assert.ok(mine().isSelf)
  assert.match(mine().name, /^(?!.*\.local$).+/)
})

test('a pause ends by itself even when the router was away at that moment', async (t) => {
  const { router, round, pass } = await home(t)
  await access.pause(PHONE, 10)
  assert.deepEqual(offline(router), [PHONE])
  pass(11 * 60_000)
  router.hangUp = true
  await session.poll()
  await runJobs().catch(() => {})
  router.hangUp = false
  await round()
  assert.deepEqual(offline(router), [])
  assert.deepEqual(access.blocksFor('r'), [])
})

test('a lost answer never leaves a device cut off with nothing to lift it', async (t) => {
  const { router, round, pass } = await home(t)
  router.dropReplyTo = 3 // the filter is switched on, the answer never arrives
  await assert.rejects(access.pause(PHONE, 10), { code: 'unreachable' })
  await round()
  assert.equal(offline(router).length, access.blocksFor('r').length) // the record agrees with the router either way
  pass(11 * 60_000)
  await round()
  assert.deepEqual(offline(router), [])
})

test('a failed unblock keeps its reason, so the end of the pause still lifts it', async (t) => {
  const { router, round, pass } = await home(t)
  await access.pause(PHONE, 10)
  router.hangUp = true
  await assert.rejects(access.block(PHONE, false), { code: 'unreachable' })
  assert.equal(access.blocksFor('r').length, 1)
  router.hangUp = false
  pass(11 * 60_000)
  await round()
  assert.deepEqual(offline(router), [])
})

test('a pause on a device blocked on the router page does not unblock it', async (t) => {
  const { router, round, pass } = await home(t)
  router.wifiFilter = { on: true, allow: false, rules: [{ path: 'wifi.own', ssid: 'SSID-5', name: 'phone', mac: PHONE }] }
  pass(60_000)
  await round()
  await access.pause(PHONE, 10)
  pass(11 * 60_000)
  await round()
  assert.deepEqual(offline(router), [PHONE])
})

test('one refused bedtime does not stop the others', async (t) => {
  const { router, round } = await home(t)
  router.wifiFilter = { on: true, allow: false, rules: Array.from({ length: 8 }, (_, i) => ({ path: `wifi.x${i}`, ssid: 'SSID-5', name: `d${i}`, mac: `AA:BB:CC:DD:FF:0${i}` })) }
  for (const mac of [PHONE, TV]) db.prepare("INSERT INTO schedules (router, mac, days, start, stop) VALUES ('r', ?, '0123456', 0, 0)").run(mac)
  await round()
  assert.ok(!offline(router).includes(PHONE)) // the Wi-Fi list is full
  assert.ok(offline(router).includes(TV)) // the cable list is not
})

test('cutting everyone is all or nothing', async (t) => {
  const { router, round, pass } = await home(t)
  router.devices.push({ mac: 'AA:BB:CC:DD:EE:03', ip: '192.168.1.4', port: 'SSID1', online: true, name: 'tablet' })
  await round()
  session.snapshot!.devices.push({ mac: 'AA:BB:CC:DD:EE:0A', online: true, isSelf: true } as never)
  router.refuseWrite = 5
  await assert.rejects(access.cutEveryone(true))
  assert.deepEqual(offline(router), [])
  assert.deepEqual(access.blocksFor('r'), [])
  pass(0)
})

test('signing out lifts what only Bawaba would have lifted, and keeps blocks set by hand', async (t) => {
  const { router, round, pass } = await home(t)
  router.devices[1]!.online = true
  await access.block(TV, true)
  await access.pause(PHONE, 60)
  await access.leave(async () => {})
  assert.deepEqual(offline(router), [TV])
  pass(60_000)
  await round()
})

test('priority gives every device its own limit back', async (t) => {
  const { router, round, pass } = await home(t)
  router.devices[1]!.online = true
  await call('setLimit', { mac: TV, downMbps: 20 })
  pass(60_000)
  await round()
  await access.setPriority(PHONE, 5, 30)
  const tv = async () => (await session.driver!.devices()).find((d) => d.mac === TV)!.limitDownMbps
  assert.equal(await tv(), 5)
  await access.setPriority(null)
  assert.equal(await tv(), 20)
  assert.equal(access.priority('r'), null)
})

test('a reading in the middle of a change does not spoil it', async (t) => {
  const { router } = await home(t)
  router.delayMs = 3
  await Promise.all([access.block(PHONE, true), session.poll(), session.poll(), call('setLimit', { mac: TV, downMbps: 8 })])
  assert.deepEqual(offline(router), [PHONE])
  for (const w of router.writes) assert.equal(w.form.get('x.X_HW_Token'), w.issued)
})

test('allowing a device and then pausing it right away still ends', async (t) => {
  const { router, round, pass } = await home(t)
  await access.block(PHONE, true)
  await round()
  await access.block(PHONE, false)
  await access.pause(PHONE, 10) // the last reading still says blocked
  assert.deepEqual(access.blocksFor('r').map((b) => b.reason), ['pause'])
  pass(11 * 60_000)
  await round()
  assert.deepEqual(offline(router), [])
})

test('a change whose answer and undo are both lost still ends', async (t) => {
  const { router, driver, round, pass } = await home(t)
  router.lanFilter.on = true // one write is the whole block, and the last reading is seconds old
  const ask = driver.http.request.bind(driver.http)
  let down = false
  driver.http.request = async (path, o) => {
    if (down) throw new RouterError('unreachable', 'down')
    const r = await ask(path, o)
    if (path.includes('add.cgi')) { down = true; throw new RouterError('unreachable', 'the answer was lost') }
    return r
  }
  await assert.rejects(access.pause(TV, 10), { code: 'unreachable' })
  down = false
  await round()
  assert.deepEqual(offline(router), [TV])
  assert.deepEqual(access.blocksFor('r').map((b) => b.reason), ['pause'])
  pass(11 * 60_000)
  await round()
  assert.deepEqual(offline(router), [])
})

for (const on of [true, false]) test(`losing the session halfway through a pause leaves nothing behind (filter ${on ? 'on' : 'off'})`, async (t) => {
  const { router, driver, round, pass } = await home(t)
  router.wifiFilter.on = on
  const write = driver.write.bind(driver)
  let n = 0
  driver.write = async (...a: Parameters<typeof write>) => { await write(...a); if (++n === 2) router.kickOut() }
  await assert.rejects(access.pause(PHONE, 10), { code: 'session_busy' })
  assert.equal(offline(router).length, 1) // both rules are in, and Bawaba is locked out
  pass(3 * 60_000)
  for (let i = 0; i < 2; i++) await round()
  assert.equal(offline(router).length, access.blocksFor('r').length)
  pass(11 * 60_000)
  for (let i = 0; i < 2; i++) await round()
  assert.deepEqual(router.wifiFilter.rules, [])
  assert.deepEqual(access.blocksFor('r'), [])
})

test('a filter page that fails to load is not taken for an empty one', async (t) => {
  const { router, round, pass } = await home(t)
  await access.pause(PHONE, 10)
  router.broken = ['wlanmacfilter.asp']
  await assert.rejects(access.block(PHONE, false))
  assert.deepEqual(access.blocksFor('r').map((b) => b.reason), ['pause'])
  router.broken = []
  pass(11 * 60_000)
  await round()
  assert.deepEqual(offline(router), [])
})

test('signing out during a bedtime lets everyone back and cuts nobody again', async (t) => {
  const { router, round } = await home(t)
  router.wifiFilter.on = true
  router.devices.push(...more('03', '04', '05'))
  await round()
  for (const d of more('03', '04', '05')) db.prepare("INSERT INTO schedules (router, mac, days, start, stop) VALUES ('r', ?, '0123456', 0, 0)").run(d.mac)
  await runJobs()
  assert.equal(offline(router).length, 3)
  router.delayMs = 15
  assert.deepEqual(await post('/disconnect'), { left: [] })
  await new Promise((r) => setTimeout(r, 400))
  assert.deepEqual(offline(router), [])
  assert.equal(session.driver, null)
})

test('a refused change never traps the owner: signing out works and says who is left, forgetting waits', async (t) => {
  const { router, driver } = await home(t)
  await access.pause(PHONE, 10)
  const real = driver.setBlocked.bind(driver)
  driver.setBlocked = async () => { throw new RouterError('rejected', 'no') }
  await assert.rejects(post('/forget', { id: 'r' }), { code: 'rejected' })
  assert.equal(access.blocksFor('r').length, 1)
  assert.deepEqual(await post('/disconnect'), { left: ['phone'] })
  assert.equal(session.driver, null)
  assert.deepEqual(offline(router), [PHONE])
  assert.equal(access.blocksFor('r').length, 1) // the next sign-in lifts it
  driver.setBlocked = real
})

test('one refused restore after a priority does not keep the others slow', async (t) => {
  const { router, driver, round, pass } = await home(t)
  router.devices.push(...more('03', '04'))
  pass(60_000)
  await round()
  await access.setPriority(TV, 2, 10)
  assert.equal(router.qos.rules.length, 3)
  const real = driver.setLimit.bind(driver)
  driver.setLimit = async (mac, limit) => { if (mac === PHONE) throw new RouterError('rejected', 'no'); return real(mac, limit) }
  await assert.rejects(access.setPriority(null), { code: 'rejected' })
  assert.deepEqual(router.qos.rules.map((r) => r.dst), [PHONE])
  driver.setLimit = real
  await round()
  assert.deepEqual(router.qos.rules, [])
  assert.equal(access.priority('r'), null)
})

test('a router known by its hardware address keeps that check when it learns HTTPS', () => {
  assert.equal(pinFor('mac:1', false, 'mac:1'), 'mac:1')
  assert.equal(pinFor(undefined, false, 'mac:1'), 'mac:1')
  assert.equal(pinFor('mac:1', true, 'mac:1'), undefined) // the certificate takes over
  assert.equal(pinFor('AB:CD', true, null), 'AB:CD')
  for (const [pin, secure, hardware] of [['mac:1', true, 'mac:2'], ['mac:1', false, null], ['AB:CD', false, 'mac:1']] as const) assert.throws(() => pinFor(pin, secure, hardware), { code: 'cert_changed' })
})

test('this Mac is found in the list even when macOS hides its hardware address', () => {
  const row = (mac: string, ip: string, online = true) => ({ mac, ip, online })
  const me = row('36:00:00:00:00:D7', '192.168.1.53'), old = row('42:00:00:00:00:C8', '192.168.1.53', false), other = row(TV, '192.168.1.8')
  const ips = new Set(['192.168.1.53'])
  assert.deepEqual([...findSelf([old, me, other], new Set([me.mac]), ips)], [me.mac])
  // Someone who used this address before is still listed, but offline.
  assert.deepEqual([...findSelf([old, me, other], new Set(), ips)], [me.mac])
  assert.ok(!selfMacs().has('02:00:00:00:00:00'))
  // Android tells no app its hardware address, so a phone is known by its IP address alone.
  if (!('native' in globalThis)) assert.ok(selfMacs().size > 0)
})

test('the choice made in the first version still counts', () => {
  setting.set('dnsGoal', 'family')
  assert.deepEqual(dnsFilters(), ['adult'])
  void post('/settings', { dnsFilters: ['ads', 'malware'] })
  assert.deepEqual(dnsFilters(), ['malware', 'ads'])
  assert.throws(() => post('/settings', { dnsFilters: ['everything'] }), { code: 'invalid' })
  db.exec('DELETE FROM settings')
})

/** A Mac that moves between networks, and two saved routers. */
function wander() {
  const w = {
    ip: '192.168.1.1' as string | null, mac: 'home' as string | null, time: 0, cur: null as { id: string; gone: boolean } | null, out: false, tried: [] as string[],
    fail: null as InstanceType<typeof RouterError> | null, saved: [{ id: 'office', host: '192.168.8.1' }, { id: 'home', host: '192.168.1.1' }] as { id: string; host: string; mac?: string; family?: string }[],
  }
  const auto = autoSignIn({
    here: async () => ({ ip: w.ip, mac: w.mac }), saved: () => w.saved, current: () => w.cur, signedOut: () => w.out, now: () => w.time,
    signIn: async (id) => { w.tried.push(id); if (w.fail) throw w.fail; w.cur = { id, gone: false } },
  })
  return { w, auto }
}

test('one router is one entry, signed in or not, and what is done to it goes for both of its rows', async (t) => {
  const row = (id: string, family: string, name: string | null, mac: string | null, last: number) => db.prepare("INSERT INTO routers (id, host, family, model, name, mac, last_used) VALUES (?, '127.0.0.1', ?, 'DN8245V-56', ?, ?, ?)").run(id, family, name, mac, last)
  t.after(() => { db.exec('DELETE FROM routers'); session.router = null })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') }) // the state names the provider, which it looks up
  const shown = async () => { const s = (await (api['GET /state'] as (a: object, who: object) => Promise<{ active: string | null; routers: { id: string; watching: boolean }[] }>)({}, {})); return [s.active, s.routers.map((r) => [r.id, r.watching])] }
  row('real', 'huawei-ont', 'Home', null, 1); row('seen', 'any', null, null, 2) // watched after signing out, so used last
  const use = (id: string | null) => { session.router = id ? savedRouters().find((r) => r.id === id)! : null }
  use(null); assert.deepEqual(await shown(), [null, [['real', false]]])
  use('real'); assert.deepEqual(await shown(), ['real', [['real', false]]])
  use('seen'); assert.deepEqual(await shown(), ['real', [['real', true]]])
  // Another home at the same address is another router.
  row('hotel', 'any', null, 'cc:3', 3); db.prepare("UPDATE routers SET mac = 'aa:1' WHERE id IN ('real', 'seen')").run()
  use('hotel'); assert.deepEqual(await shown(), ['hotel', [['hotel', true], ['real', false]]])
  use(null)
  await post('/router/rename', { id: 'real', name: 'Flat' })
  assert.deepEqual(savedRouters().map((r) => [r.id, r.name]), [['hotel', null], ['seen', 'Flat'], ['real', 'Flat']])
  setting.set('report:real', { at: 1, score: 100, findings: [] })
  await post('/forget', { id: 'real' })
  assert.equal(setting.get('report:real', null), null, 'its checkup goes too')
  assert.deepEqual(savedRouters().map((r) => r.id), ['hotel'])
})

test('after a restart the saved password is used, also when the router was last watched without it', async () => {
  const { w, auto } = wander()
  w.saved = [{ id: 'seen', host: '192.168.1.1', family: 'any' }, { id: 'real', host: '192.168.1.1', family: 'huawei-ont' }]
  await auto.tick()
  assert.deepEqual(w.tried, ['real'])
})

test('a router that does not say which one it is waits for the owner’s word, and is not asked again by itself', async () => {
  const { w, auto } = wander()
  w.fail = new RouterError('cert_changed', 'x', { noLogin: true, unsure: true })
  await auto.tick(); w.time = 1e9; await auto.tick()
  assert.deepEqual(auto.status(), { id: 'home', trying: false, code: 'unsure' })
  assert.deepEqual(w.tried, ['home'])
  w.cur = { id: 'home', gone: false }
  await auto.tick()
  assert.equal(auto.status(), null)
})

test('two homes with the same model at the same address stay two routers', async () => {
  const at = (id: string, mac: string | null) => ({ id, host: '192.168.1.1', family: 'zte', mac })
  const home = at('home', 'a:b:c:1:2:3'), shop = at('shop', 'a:b:c:9:9:9'), old = at('old', null)
  assert.equal(sameRouter([shop, home], '192.168.1.1', 'zte', 'a:b:c:1:2:3'), home)
  assert.equal(sameRouter([shop, home], '192.168.1.1', 'zte', 'f:f:f:f:f:f'), undefined) // a third home is a new entry
  assert.equal(sameRouter([shop, old], '192.168.1.1', 'zte', 'a:b:c:1:2:3'), old) // saved before hardware addresses were kept
  assert.equal(sameRouter([home], '192.168.1.1', 'huawei-ont', 'a:b:c:1:2:3'), undefined)
  // By itself Bawaba only signs in to the one this Mac is really on.
  const { w, auto } = wander()
  w.saved = [{ id: 'shop', host: '192.168.1.1', mac: 'shop' }, { id: 'home', host: '192.168.1.1', mac: 'home' }]
  await auto.tick()
  assert.deepEqual(w.tried, ['home'])
  w.cur = null; w.mac = 'a hotel'
  await auto.tick()
  assert.deepEqual(w.tried, ['home'])
})

test('a pause from before a restart ends on time, not at the next look a minute later', async (t) => {
  const { router } = await home(t)
  await post('/device/pause', { mac: 'AA:BB:CC:DD:EE:02', minutes: 15 })
  assert.deepEqual(offline(router), ['AA:BB:CC:DD:EE:02'])
  db.prepare('UPDATE blocks SET until = ?').run(Date.now() + 700)
  wake() // what a fresh start does. It sees the pause, which is not over yet
  await new Promise((r) => setTimeout(r, 2_500))
  assert.deepEqual(offline(router), [])
})

test('while Bawaba finds out which router this is, the first screen can already say it is signing in', async () => {
  const { w, auto } = wander()
  w.saved = [{ id: 'home', host: '192.168.1.1', mac: 'home' }]; w.mac = 'home'
  const first = auto.tick()
  assert.equal(auto.looking(), true)
  await first
  assert.equal(auto.looking(), false)
  w.cur = null; w.out = true
  const second = auto.tick()
  assert.equal(auto.looking(), false, 'whoever signed out sees the list')
  await second
})

test('a router keeps the name its owner gave it, and an empty name brings the model back', async (t) => {
  db.prepare("INSERT INTO routers (id, host, family, model, last_used) VALUES ('r', '127.0.0.1', 'huawei-ont', 'DN8245V-56', 0)").run()
  t.after(() => db.exec("DELETE FROM routers WHERE id = 'r'"))
  await home(t)
  await post('/router/rename', { id: 'r', name: '  بيت العيلة ' })
  assert.equal(savedRouters().find((r) => r.id === 'r')!.name, 'بيت العيلة')
  assert.equal(session.snapshot!.router.name, 'بيت العيلة')
  await session.poll()
  assert.equal(session.snapshot!.router.name, 'بيت العيلة')
  await post('/router/rename', { id: 'r', name: '' })
  assert.equal(session.snapshot!.router.name, null)
  await assert.rejects(async () => post('/router/rename', { id: 'nobody', name: 'x' }), { code: 'invalid' })
})

test('a phone can never read a saved password', async () => {
  await assert.rejects((api['POST /router/login'] as (a: object, who: object) => Promise<unknown>)({ id: 'r' }, { phone: 1 }), { code: 'invalid' })
})

test('a double tap shares one sign-in, but another router or password is never answered with its result', async () => {
  // Nothing answers on this address, so every real attempt fails with an error of its own.
  const go = (host: string, password: string) => session.connect(host, { username: 'admin', password }, false).catch((e: unknown) => e)
  const [first, again, otherPassword, otherRouter] = await Promise.all([go('127.0.0.1', 'a'), go('127.0.0.1', 'a'), go('127.0.0.1', 'b'), go('localhost', 'a')])
  assert.ok(first instanceof RouterError)
  assert.equal(first, again)
  assert.equal(new Set([first, otherPassword, otherRouter]).size, 3)
})

test('signs in to the saved router this Mac is on, not the last one used', async () => {
  const { w, auto } = wander()
  await auto.tick(); await auto.tick()
  assert.deepEqual(w.tried, ['home'])
  assert.equal(auto.status(), null)
  // At the office the home router no longer answers.
  w.cur = { id: 'home', gone: true }; w.ip = '192.168.8.1'; w.mac = 'office'
  await auto.tick()
  assert.deepEqual(w.tried, ['home', 'office'])
})

test('a router that restarts does not send Bawaba to another one', async () => {
  const { w, auto } = wander()
  w.cur = { id: 'office', gone: false }
  await auto.tick() // signed in by hand to a second router while going through the first
  w.cur.gone = true
  await auto.tick()
  assert.deepEqual(w.tried, [])
})

test('signing out means staying out', async () => {
  const { w, auto } = wander()
  w.out = true
  await auto.tick()
  w.ip = '192.168.8.1'; w.mac = 'office'
  await auto.tick()
  assert.deepEqual(w.tried, [])
})

test('a busy router is tried again after two minutes, and a refused password is never repeated', async () => {
  const { w, auto } = wander()
  w.fail = new RouterError('session_busy', 'busy')
  await auto.tick(); w.time += 60_000; await auto.tick()
  assert.deepEqual([w.tried.length, auto.status()], [1, { id: 'home', trying: false, code: 'session_busy' }])
  w.time += 61_000; await auto.tick()
  assert.equal(w.tried.length, 2)
  w.fail = new RouterError('bad_credentials', 'no')
  w.time += 121_000; await auto.tick(); w.time += 9e9; await auto.tick()
  assert.equal(w.tried.length, 3)
})

test('with a VPN on or the Wi-Fi still joining, the last router used gets a quiet try', async () => {
  const { w, auto } = wander()
  w.ip = null; w.mac = null; w.fail = new RouterError('unreachable', 'gone')
  await auto.tick()
  assert.deepEqual([w.tried, auto.status()], [['office'], null])
  // The Wi-Fi came up: no need to wait out the two minutes.
  w.ip = '192.168.1.1'; w.mac = 'home'; w.fail = null
  await auto.tick()
  assert.deepEqual(w.tried, ['office', 'home'])
})

test('another router at the same address is asked nothing, so it never gets this one’s password', async (t) => {
  const { router, round } = await home(t)
  session.router!.mac = 'aa:1'
  const real = session.hardware
  t.after(() => { session.hardware = real })
  session.hardware = async () => 'mac:aa:1'
  await round()
  assert.ok(!session.snapshot!.error)
  const seen = router.logins
  let hits = 0
  session.hardware = async () => { hits++; return 'mac:bb:2' }
  const driver = session.driver!
  for (const m of ['devices', 'lan', 'login'] as const) (driver as unknown as Record<string, unknown>)[m] = async () => assert.fail(`asked for ${m}`)
  await session.poll()
  assert.equal((session.snapshot as { error?: { code: string } } | null)?.error?.code, 'elsewhere')
  await assert.rejects(call('lan'), { code: 'elsewhere' })
  assert.equal(router.logins, seen)
  assert.ok(hits >= 2)
  // A lookup that finds nothing is no reason to stop.
  session.hardware = async () => null
  await assert.rejects(call('lan'), /asked for lan/)
})

test('another home with the same address moves Bawaba to its own router, once', async () => {
  const { w, auto } = wander()
  w.saved = [{ id: 'home', host: '192.168.1.1', mac: 'h' }, { id: 'parents', host: '192.168.1.1', mac: 'p' }]
  w.cur = { id: 'home', gone: false }; w.mac = 'h'
  await auto.tick()
  w.mac = 'p'; w.fail = new RouterError('bad_credentials', 'no')
  await auto.tick(); await auto.tick(); await auto.tick()
  assert.deepEqual(w.tried, ['parents'])
})

test('the log says which device or network a change was about', async (t) => {
  const { round } = await home(t)
  await round()
  const before = session.snapshot!.devices.find((d) => d.mac === TV)!.name || TV
  await post('/device/rename', { mac: TV, name: 'Living room' })
  await call('setLimit', { mac: TV, downMbps: 5 })
  const [wifi] = await session.driver!.wifi!()
  await call('setWifi', { id: wifi!.id, patch: { ssid: 'New name' } })
  const said = db.prepare("SELECT kind, data FROM events WHERE kind IN ('renamed', 'setLimit', 'setWifi') ORDER BY id").all().map((e) => ({ kind: e.kind, ...JSON.parse(String(e.data)) }))
  assert.deepEqual(said.map((e) => [e.kind, e.was ?? null, e.name]), [['renamed', before, 'Living room'], ['setLimit', null, 'Living room'], ['setWifi', null, wifi!.ssid]])
  assert.equal(said[2].ssid, 'New name')
})

test('the log keeps offline schedules, and says when the router answers again', async (t) => {
  const { round } = await home(t)
  await round()
  const lines = () => db.prepare("SELECT kind, data FROM events WHERE kind LIKE 'schedule_%' OR kind LIKE 'router_%' ORDER BY id").all().map((e) => [e.kind, JSON.parse(String(e.data)).mac ?? null])
  await post('/schedule', { mac: TV, days: '0', start: 60, stop: 120 })
  const { id } = db.prepare('SELECT id FROM schedules').get() as { id: number }
  await post('/schedule/toggle', { id, on: false })
  await post('/schedule/delete', { id })
  assert.deepEqual(lines(), [['schedule_add', TV], ['schedule_disable', TV], ['schedule_remove', TV]])
  const devices = session.driver!.devices
  session.driver!.devices = async () => { throw new RouterError('unreachable', 'no answer') }
  await session.poll(); await session.poll()
  session.driver!.devices = devices
  await session.poll(); await session.poll()
  assert.deepEqual(lines().slice(3).map(([kind]) => kind), ['router_error', 'router_back'])
})

test('the password joins the entry from before it, also on a phone that cannot read hardware addresses', () => {
  const row = (id: string, family: string, host: string, mac: string | null) => ({ id, family, host, mac })
  const home = row('home', 'any', '192.168.1.1', 'aa:1'), phone = row('phone', 'any', '192.168.1.1', null), real = row('real', 'zte', '192.168.1.1', 'aa:1')
  assert.equal(watchedBefore([real, home], '192.168.1.1', 'aa:1')?.id, 'home')
  assert.equal(watchedBefore([real, phone], '192.168.1.1', null)?.id, 'phone')
  // Another home can use the same address, and its history stays its own.
  assert.equal(watchedBefore([home], '192.168.1.1', 'bb:2'), undefined)
  assert.equal(watchedBefore([home], '192.168.1.1', null), undefined)
  assert.equal(watchedBefore([home], '192.168.8.1', 'aa:1'), undefined)
})

const own = (mac: string, name: string, online: boolean) => ({ mac, ip: '192.168.1.60', port: 'SSID5', online, name })
const joins = () => (db.prepare("SELECT data FROM events WHERE kind = 'device_joined'").all() as { data: string }[]).map((e) => JSON.parse(e.data).name)

test('the whole list counts a phone once, and leaves out what only the router still remembers', async (t) => {
  const { router, round } = await home(t)
  router.devices.find((d) => d.mac === TV)!.online = true
  const listed = () => session.snapshot!.devices.filter((d) => !d.stale).map((d) => d.mac)
  router.devices.push(own('0A:00:00:00:00:01', 'moms-phone', true), own('0A:00:00:00:00:02', 'moms-phone', false), own('AA:BB:CC:00:00:07', 'guest', false), own('AA:BB:CC:00:00:08', 'console', false))
  await round()
  assert.ok(listed().includes('0A:00:00:00:00:01'))
  for (const mac of ['0A:00:00:00:00:02', 'AA:BB:CC:00:00:07', 'AA:BB:CC:00:00:08']) assert.ok(!listed().includes(mac), mac)

  // The phone comes back under another address: the old one leaves the list, and the count stays the same.
  const before = listed().length
  router.devices.find((d) => d.mac === '0A:00:00:00:00:01')!.online = false
  router.devices.find((d) => d.mac === '0A:00:00:00:00:02')!.online = true
  await new Promise((r) => setTimeout(r, 5))
  await round()
  assert.ok(!listed().includes('0A:00:00:00:00:01'))
  assert.equal(listed().length, before)

  // Whoever was home and left is still listed. So is one that never came, once the owner gave it a name or a rule.
  router.devices.find((d) => d.mac === TV)!.online = false
  await post('/device/rename', { mac: 'AA:BB:CC:00:00:08', name: 'Old console' })
  await post('/device/block', { mac: 'AA:BB:CC:00:00:07', on: true })
  await round()
  for (const mac of [TV, 'AA:BB:CC:00:00:08', 'AA:BB:CC:00:00:07']) assert.ok(listed().includes(mac), mac)
})

test('nobody is new until the router has said who is who', async (t) => {
  const { router, round } = await home(t)
  db.exec("DELETE FROM devices; DELETE FROM events")
  // Weeks of watching without a password on Android left nothing but IP addresses.
  db.prepare('INSERT INTO devices (router, mac, first_seen, last_seen, seen_ack) VALUES (?, ?, 1, 1, 1)').run('r', ipMac('192.168.1.60'))
  await round()
  assert.deepEqual(joins(), [])
  assert.ok(session.snapshot!.devices.every((d) => !d.isNew))
  router.devices.push(...more('09'))
  await round()
  assert.deepEqual(joins(), ['d09'])
  assert.deepEqual(session.snapshot!.devices.filter((d) => d.isNew).map((d) => d.hostname), ['d09'])
})

test('a phone the owner knows is not announced again when it makes up a new address', () => {
  const d = (mac: string, hostname: string, seen_ack = 1) => ({ mac, hostname, seen_ack })
  const old = d('0A:00:00:00:00:01', 'moms-phone'), back = d('0A:00:00:00:00:02', 'moms-phone')
  assert.equal(cameBack(back, [old], new Set([back.mac])), true)
  // Both at home: two phones. A name nobody confirmed, no name, and a real address do not count.
  assert.equal(cameBack(back, [old], new Set([back.mac, old.mac])), false)
  assert.equal(cameBack(back, [{ ...old, seen_ack: 0 }], new Set()), false)
  assert.equal(cameBack(d('0A:00:00:00:00:02', ''), [d('0A:00:00:00:00:01', '')], new Set()), false)
  assert.equal(cameBack(d('A8:00:00:00:00:02', 'moms-phone'), [old], new Set()), false)
  // A real address never stands for another device with the same name.
  const seen = (mac: string, lastSeen: number) => ({ mac, hostname: 'tv', online: false, lastSeen })
  assert.equal(isStale(seen('A8:00:00:00:00:01', 5), [seen('A8:00:00:00:00:02', 9)]), false)
})
