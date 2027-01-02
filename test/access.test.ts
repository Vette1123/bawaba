import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
const access = await import('../server/access.ts')
const { db, setting } = await import('../server/db.ts')
const { session, phoneMacs } = await import('../server/session.ts')

const TV = '00:00:5E:00:53:01', KID = '00:00:5E:00:53:02', PS = '00:00:5E:00:53:03'
const wire: { blocked: Map<string, boolean>; limits: Map<string, { downMbps?: number; upMbps?: number }> } = { blocked: new Map(), limits: new Map() }
const seed = (mac: string, extra = {}) => ({ mac, ip: '', hostname: '', name: mac.slice(-2), band: '5', online: true, blocked: false, isSelf: false, randomMac: false, isNew: false, pausedUntil: null, blockedBy: [], group: null, allowance: null, firstSeen: 1, lastSeen: 1, ...extra })
// The same from the router itself: Bawaba reads it again in the background, also in the middle of a test.
const home = () => [seed(TV), seed(KID, { limitDownMbps: 3 }), seed(PS)]

beforeEach(() => {
  for (const t of ['blocks', 'schedules', 'allowances', 'passes', 'usage', 'devices', 'settings']) db.exec(`DELETE FROM ${t}`)
  wire.blocked.clear(); wire.limits.clear(); phoneMacs.clear()
  setting.set('notifications', false)
  session.driver = {
    family: 'fake', login: async () => {}, logout: async () => {}, info: async () => ({}) as never, devices: async () => home(),
    setBlocked: async (m: string, on: boolean) => { wire.blocked.set(m, on) },
    setLimit: async (m: string, l: object) => { wire.limits.set(m, l) },
  } as never
  session.router = { id: 'r', host: '192.168.1.1', family: 'fake', model: 'Fake', name: null, pin: null, username: null, last_used: 0 }
  session.snapshot = { at: Date.now(), devices: home() } as never
})
const reasons = (mac: string) => access.blocksFor('r').filter((b) => b.mac === mac).map((b) => b.reason).sort()
const at = (h: number, m = 0) => new Date(2026, 1, 3, h, m) // a Tuesday

test('kick is a block that ends by itself after a minute', async () => {
  await access.kick(TV)
  const [b] = access.blocksFor('r')
  assert.equal(b!.reason, 'kick')
  assert.ok(b!.until! - Date.now() > 55_000 && b!.until! - Date.now() <= 60_000)
  assert.equal(wire.blocked.get(TV), true)
})

test('a phone cannot cut itself off, and nobody can cut the Mac off', async () => {
  await assert.rejects(access.block(TV, true, TV), /phone in your hand/)
  await assert.rejects(access.pause(TV, 5, TV), /phone in your hand/)
  await access.block(TV, true, KID)
  assert.deepEqual(reasons(TV), ['manual'])
})

test('cutting everyone keeps paired phones online', async () => {
  phoneMacs.add(TV)
  session.snapshot!.devices.push(seed('00:00:5E:00:53:09', { isSelf: true }) as never)
  await access.cutEveryone(true)
  assert.deepEqual([wire.blocked.get(TV), wire.blocked.get(KID), wire.blocked.get(PS)], [undefined, true, true])
})

test('windows end on the right day, also across midnight', () => {
  assert.equal(access.windowEnd({ start: 60, stop: 120 }, at(1, 30)), at(2).getTime())
  assert.equal(access.windowEnd({ start: 22 * 60, stop: 7 * 60 }, at(23)), at(24 + 7).getTime())
  assert.equal(access.windowEnd({ start: 22 * 60, stop: 7 * 60 }, at(3)), at(7).getTime())
})

test('letting a device back in by hand outlasts its schedule until that window ends', async () => {
  const now = new Date(), m = now.getHours() * 60 + now.getMinutes()
  db.prepare("INSERT INTO schedules (router, mac, days, start, stop) VALUES ('r', ?, '0123456', ?, ?)").run(KID, (m + 1440 - 5) % 1440, (m + 30) % 1440)
  assert.ok(access.dueNow('r', now).schedule.has(KID))
  await access.block(KID, false)
  assert.equal(access.dueNow('r', now).schedule.has(KID), false)
  assert.equal(access.dueNow('r', new Date(now.getTime() + 24 * 3_600_000)).schedule.has(KID), true)
})

test('daily time runs out, extra time counts from now, and restoring by hand holds until midnight', async () => {
  const now = new Date(), hour = Math.floor(now.getTime() / 3_600_000)
  await access.setAllowance(KID, 60)
  assert.equal(access.dueNow('r', now).allowance.has(KID), false)
  db.prepare("INSERT INTO usage (router, mac, hour, online_sec) VALUES ('r', ?, ?, ?)").run(KID, hour, 75 * 60)
  assert.equal(access.dueNow('r', now).allowance.has(KID), true)
  access.extraTime(KID, 30)
  assert.equal(access.allowedToday(access.allowances('r')[0]!, now), 105)
  assert.equal(access.dueNow('r', now).allowance.has(KID), false)
  assert.equal(access.allowedToday(access.allowances('r')[0]!, new Date(now.getTime() + 86_400_000)), 60, 'extra time is for one day')
  await access.setAllowance(KID, 10)
  db.prepare("INSERT INTO blocks VALUES ('r', ?, 'allowance', NULL)").run(KID)
  db.prepare("UPDATE allowances SET extra = 0").run()
  await access.block(KID, false)
  assert.equal(access.dueNow('r', now).allowance.has(KID), false)
  await access.setAllowance(KID, 0)
  assert.equal(access.allowances('r').length, 0)
})

test('the door: letting in lifts the hold, opening it lets everyone in', async () => {
  await access.setDoor('ask')
  assert.equal(access.door('r'), 'ask')
  for (const mac of [TV, PS]) db.prepare("INSERT INTO blocks VALUES ('r', ?, 'door', NULL)").run(mac)
  await access.letIn([TV])
  assert.deepEqual([reasons(TV), reasons(PS)], [[], ['door']])
  await access.setDoor('open')
  assert.deepEqual(reasons(PS), [])
  assert.equal(wire.blocked.get(PS), false)
})

test('a device put first slows the rest, and their own limits come back', async () => {
  await access.setPriority(PS, 5, 60)
  assert.equal(wire.limits.has(PS), false)
  assert.equal(wire.limits.get(TV)!.downMbps, 5)
  assert.equal(wire.limits.get(KID)!.downMbps, 3, 'never faster than the limit it already had')
  await access.setPriority(null)
  assert.deepEqual(wire.limits.get(TV), {})
  assert.deepEqual(wire.limits.get(KID), { downMbps: 3 })
  assert.equal(access.priority('r'), null)
})
