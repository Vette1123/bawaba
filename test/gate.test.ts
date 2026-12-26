import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BAR_MS, BARS, lineState, toBars } from '../web/src/lib/gate.ts'

const now = 1000 * BAR_MS + 60_000
const point = (at: number, net: number | null, loss = 0) => ({ at, gw: 2, net, loss })
const points = (...nets: (number | null)[]) => ({ points: nets.map((n, i) => point(i, n, n === null ? 100 : 0)), outages: [] })

test('empty history gives 48 empty bars', () => {
  const bars = toBars({ points: [], outages: [] }, now)
  assert.equal(bars.length, BARS)
  assert.equal(BARS, 48)
  assert.ok(bars.every((b) => b.state === 'none' && b.ms === null))
  assert.equal(bars.at(-1)!.from, 1000 * BAR_MS)
})

test('an outage marks exactly the bars it overlaps', () => {
  const end = 990 * BAR_MS + 5 * 60_000
  const bars = toBars({ points: [], outages: [{ at: end, minutes: 10 }] }, now)
  assert.deepEqual(bars.flatMap((b) => (b.state === 'outage' ? [[b.from / BAR_MS, b.outageMin]] : [])), [[989, 5], [990, 5]])
})

test('bars grade response time and loss', () => {
  const bar = (net: number | null, loss = 0) => toBars({ points: [point(now, net, loss)], outages: [] }, now).at(-1)!.state
  assert.equal(bar(30), 'good')
  assert.equal(bar(180), 'slow')
  assert.equal(bar(null, 100), 'outage')
  assert.equal(bar(199, 67), 'slow', 'it answered, so the bar agrees with “No outages”')
})

test('lineState', () => {
  const steady = Array<number>(10).fill(40)
  assert.equal(lineState(points()), 'starting')
  assert.equal(lineState(points(40, 40, 40)), 'starting')
  assert.equal(lineState(points(...steady)), 'excellent')
  assert.equal(lineState(points(...steady, 200, 200, 200)), 'slow')
  assert.equal(lineState(points(...steady, null)), 'down')
  assert.equal(lineState(points(null)), 'down')
})
