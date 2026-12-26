import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

const folder = mkdtempSync(join(tmpdir(), 'bawaba-'))
process.env.BAWABA_DATA = folder
// A database from before the history knew its router: two routers, one line sample and one speed test.
const old = new DatabaseSync(join(folder, 'bawaba.db'))
const HOME = 'zte@192.168.1.1#home', SHOP = 'huawei@192.168.1.5#shop', LONG_AGO = Date.now() - 10 * 86_400_000
old.exec(`
  CREATE TABLE routers (id TEXT PRIMARY KEY, host TEXT NOT NULL, family TEXT NOT NULL, model TEXT NOT NULL, name TEXT, pin TEXT, username TEXT, last_used INTEGER NOT NULL);
  INSERT INTO routers VALUES ('${SHOP}', '192.168.1.5', 'huawei', 'DN8245V', NULL, NULL, NULL, 1), ('${HOME}', '192.168.1.1', 'zte', 'H188A', NULL, NULL, NULL, 2);
  CREATE TABLE runs (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL);
  INSERT INTO runs (at, kind, data) VALUES (${LONG_AGO}, 'speed', '{"downMbps":31}');
  CREATE TABLE health (at INTEGER PRIMARY KEY, gw REAL, net REAL, loss REAL NOT NULL);
  INSERT INTO health VALUES (${LONG_AGO}, 1, 22, 0);
`)
old.close()
const { healthHistory, lineNow, sample } = await import('../server/health.ts')
const { db, logEvent, runs, saveRun } = await import('../server/db.ts')
const { session } = await import('../server/session.ts')
const { api } = await import('../server/api.ts')
const me = { mac: null } as unknown as Parameters<(typeof api)[string]>[1]
/** Bawaba looks after this router now. */
const on = (id: string | null) => { session.router = id ? ({ id, host: '192.168.1.1' } as NonNullable<typeof session.router>) : null }

test('a line that stalls for a moment is asked again before it counts as down', async () => {
  const reading = (lossPct: number) => ({ sent: 3, lossPct, minMs: null, avgMs: lossPct === 100 ? null : 47, maxMs: null, jitterMs: null })
  const after = async (...losses: number[]) => { let n = 0; const r = await lineNow(async () => reading(losses[n++]!), 1); return [r.lossPct, n] }
  assert.deepEqual(await after(100, 0), [0, 2], 'back a moment later')
  assert.deepEqual(await after(100, 100), [100, 2], 'really down')
  assert.deepEqual(await after(67), [67, 1], 'something came back, so nothing more is asked')
})

test('what was measured before stays with the router used last', () => {
  on(SHOP)
  assert.deepEqual([healthHistory(720).points, runs(SHOP, 'speed')], [[], []])
  on(HOME)
  assert.deepEqual([healthHistory(720).points.map((p) => p.net), runs(HOME, 'speed').map((r) => r.data)], [[22], [{ downMbps: 31 }]])
  on(null)
})

test('history keeps only the asked window, oldest first', () => {
  const add = db.prepare('INSERT INTO health (at, gw, net, loss) VALUES (?, ?, ?, ?)')
  const now = Date.now()
  add.run(now - 25 * 3_600_000, 9, 99, 0)
  add.run(now - 60_000, 2, 40, 0)
  add.run(now - 3_600_000, 3, null, 100)
  const { points } = healthHistory(24)
  assert.deepEqual(points.map((p) => [p.gw, p.net, p.loss]), [[3, null, 100], [2, 40, 0]])
})

test('outages in the window come back newest first', () => {
  logEvent(null, 'internet_up', { minutes: 3 })
  logEvent(null, 'internet_down', {})
  logEvent(null, 'internet_up', { minutes: 7 })
  assert.deepEqual(healthHistory(24).outages.map((o) => o.minutes), [7, 3])
})

test('a day of minute samples comes back averaged into at most 241 points', () => {
  db.exec('DELETE FROM health')
  const add = db.prepare('INSERT INTO health (at, gw, net, loss) VALUES (?, ?, ?, ?)')
  const now = Date.now()
  for (let i = 1; i < 1440; i++) add.run(now - i * 60_000, 2, i % 2 ? 40 : 60, 0)
  const { points } = healthHistory(24)
  assert.ok(points.length >= 239 && points.length <= 241, String(points.length))
  assert.ok(Math.abs((points[100]!.net as number) - 50) <= 4)
})

test('two routers never share a history', () => {
  const now = Date.now()
  db.exec('DELETE FROM events; DELETE FROM health WHERE router IS NULL')
  sample(HOME, { gw: 2, net: 40, loss: 0 }, now - 120_000)
  sample(SHOP, { gw: 9, net: 90, loss: 0 }, now - 60_000)
  logEvent(HOME, 'internet_up', { minutes: 3 })
  logEvent(SHOP, 'renamed', { mac: 'AA', name: 'Till' })
  saveRun(HOME, 'speed', { downMbps: 30 })
  saveRun(SHOP, 'speed', { downMbps: 5 })

  on(SHOP)
  assert.deepEqual([healthHistory(24).points.map((p) => p.net), healthHistory(24).outages], [[90], []])
  assert.deepEqual((api['GET /events']!({}, me) as { kind: string }[]).map((e) => e.kind), ['renamed'])
  assert.deepEqual(runs(SHOP, 'speed', 9).map((r) => r.data), [{ downMbps: 5 }])
  api['POST /events/clear']!({}, me)
  assert.deepEqual(api['GET /events']!({}, me), [])

  on(HOME)
  assert.deepEqual([healthHistory(24).points.map((p) => p.net), healthHistory(24).outages.map((o) => o.minutes)], [[40], [3]])
  assert.deepEqual((api['GET /events']!({}, me) as { kind: string }[]).map((e) => e.kind), ['internet_up'], 'clearing the shop keeps the log of home')
  assert.deepEqual(runs(HOME, 'speed').map((r) => r.data), [{ downMbps: 30 }])
  on(null)
})

test('an outage belongs to its own router and ends when it was last seen', () => {
  const now = Date.now(), kinds = (r: string) => db.prepare("SELECT kind, data FROM events WHERE router = ? AND kind LIKE 'internet%' ORDER BY id").all(r).map((e) => `${e.kind} ${e.data}`)
  db.exec('DELETE FROM events; DELETE FROM health')
  const cut = { gw: 2, net: null, loss: 100 }, fine = { gw: 2, net: 30, loss: 0 }, min = 60_000
  sample(HOME, cut, now - 300 * min)
  sample(SHOP, fine, now - 299 * min)
  sample(HOME, cut, now - 298 * min)
  assert.deepEqual(kinds(HOME), [], 'one miss on each side of another router is not an outage')
  sample(HOME, cut, now - 297 * min)
  sample(HOME, cut, now - 290 * min)
  sample(SHOP, fine, now - 280 * min)
  assert.deepEqual([kinds(HOME), kinds(SHOP)], [['internet_down {}'], []], 'the shop is fine while home is down')
  on(HOME)
  assert.deepEqual(healthHistory(24).outages.map((o) => [o.at, o.minutes, o.going]), [[now - 290 * min, 7, true]], 'counted before it is over')
  on(SHOP)
  assert.deepEqual(healthHistory(24).outages, [])
  on(null)
  // Four hours elsewhere. Home was last seen down seven minutes in.
  sample(HOME, fine, now)
  assert.deepEqual(kinds(HOME), ['internet_down {}', 'internet_up {"minutes":7}'])
  on(HOME)
  assert.deepEqual(healthHistory(24).outages.map((o) => [o.minutes, o.going]), [[7, undefined]], 'counted once')
  on(null)
})
