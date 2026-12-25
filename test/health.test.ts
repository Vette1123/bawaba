import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
const { healthHistory } = await import('../server/health.ts')
const { db, logEvent } = await import('../server/db.ts')

test('history keeps only the asked window, oldest first', () => {
  const add = db.prepare('INSERT INTO health VALUES (?, ?, ?, ?)')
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
  const add = db.prepare('INSERT INTO health VALUES (?, ?, ?, ?)')
  const now = Date.now()
  for (let i = 1; i < 1440; i++) add.run(now - i * 60_000, 2, i % 2 ? 40 : 60, 0)
  const { points } = healthHistory(24)
  assert.ok(points.length >= 239 && points.length <= 241, String(points.length))
  assert.ok(Math.abs((points[100]!.net as number) - 50) <= 4)
})
