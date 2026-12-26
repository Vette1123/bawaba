import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { median, scoreOf } from '../server/tools/dns.ts'
import { behindCgnat, parsePing, quality, rateChannels, verdict, type PingStats } from '../server/tools/net.ts'
import { bloatGrade, rate } from '../server/tools/speed.ts'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
const { inWindow } = await import('../server/access.ts')
const { call, privateIp, validIps } = await import('../server/calls.ts')
const { session } = await import('../server/session.ts')
const { setting } = await import('../server/db.ts')
const { dismiss, lastReport } = await import('../server/assistant.ts')

test('a checkup outlives a restart, and belongs to its router', () => {
  const finding = (key: string) => ({ id: 'wps_on', key, area: 'security', level: 'warn', data: {} })
  setting.set('report:r', { at: 5, score: 50, findings: [finding('a'), finding('b')] })
  session.router = { id: 'r' } as never
  try {
    assert.equal(lastReport()?.at, 5)
    dismiss('a', true)
    assert.deepEqual(setting.get<{ findings: { key: string }[] } | null>('report:r', null)?.findings.map((f) => f.key), ['b'])
    session.router = { id: 'other' } as never
    assert.equal(lastReport(), null)
  } finally { session.router = null; dismiss('a', false) }
})

test('parsePing reads macOS output and treats silence as total loss', () => {
  const out = '5 packets transmitted, 4 packets received, 20.0% packet loss\nround-trip min/avg/max/stddev = 1.1/2.2/3.3/0.4 ms\n'
  assert.deepEqual(parsePing(out, 5), { sent: 5, lossPct: 20, minMs: 1.1, avgMs: 2.2, maxMs: 3.3, jitterMs: 0.4 })
  assert.deepEqual(parsePing('', 3), { sent: 3, lossPct: 100, minMs: null, avgMs: null, maxMs: null, jitterMs: null })
})

test('verdict blames Wi-Fi, line or router', () => {
  const p = (lossPct: number, avgMs: number | null): PingStats => ({ sent: 10, lossPct, minMs: avgMs, avgMs, maxMs: avgMs, jitterMs: 0 })
  assert.equal(verdict(p(100, null), p(100, null)), 'router_down')
  assert.equal(verdict(p(0, 2), p(100, null)), 'offline')
  assert.equal(verdict(p(10, 2), p(0, 30)), 'wifi')
  assert.equal(verdict(p(0, 26), p(0, 30)), 'wifi')
  assert.equal(verdict(p(0, 2), p(10, 30)), 'line')
  assert.equal(verdict(p(0, 2), p(0, 123)), 'line')
  assert.equal(verdict(p(0, 2), p(0, 79)), 'excellent')
  assert.equal(verdict(p(0, 2), p(0, 80)), 'good')
})

test('rateChannels removes the own network once and ignores the other band', () => {
  const all = [{ channel: 1, band: '2.4', widthMhz: 20, rssi: -40 }, { channel: 6, band: '2.4', widthMhz: 20, rssi: -80 }, { channel: 36, band: '5', widthMhz: 80, rssi: -30 }] as const
  assert.deepEqual(rateChannels([...all], '2.4', { channel: 1, rssi: -45 }), [
    { channel: 1, neighbors: 0, load: 0 }, { channel: 11, neighbors: 0, load: 0 }, { channel: 6, neighbors: 1, load: 15 },
  ])
  assert.deepEqual(rateChannels([...all], '5').at(-1), { channel: 36, neighbors: 1, load: 65 })
})

test('quality is clamped to 0..100', () => {
  assert.deepEqual([-100, -90, -67.5, -45, -20].map(quality), [0, 0, 50, 100, 100])
})

test('behindCgnat', () => {
  for (const ip of ['100.64.0.1', '100.127.255.1', '10.1.1.1', '172.16.0.1', '192.168.0.2']) assert.equal(behindCgnat(ip, undefined), true, ip)
  for (const ip of ['100.63.0.1', '100.128.0.1', '172.32.0.1', '41.33.1.2']) assert.equal(behindCgnat(ip, ip), false, ip)
  assert.equal(behindCgnat('41.33.1.2', '41.33.9.9'), true)
  assert.equal(behindCgnat('41.33.1.2', '2a00::1'), false)
  assert.equal(behindCgnat(undefined, '41.33.1.2'), false)
})

test('median and scoreOf', () => {
  assert.equal(median([]), null)
  assert.equal(median([5, 1, 3]), 3)
  assert.equal(median([4, 1, 3, 2]), 2.5)
  assert.equal(scoreOf(10, 20, 30, 0), 42)
  assert.equal(scoreOf(10, null, null, 5), 214)
  assert.equal(scoreOf(null, 20, 30, 0), null)
  assert.equal(scoreOf(10, 20, 30, 21), null)
})

test('rate measures the recent window; bloatGrade grades the added lag', () => {
  const marks: [number, number][] = [[0, 0], [1000, 1_000_000], [2000, 3_000_000]]
  assert.equal(rate(marks, 1000), 16)
  assert.equal(rate(marks, 60_000), 12)
  assert.equal(rate([[0, 0]], 1000), 0)
  assert.deepEqual([4, 5, 30, 60, 200, 400].map((d) => bloatGrade(10, 10 + d)), ['A+', 'A', 'B', 'C', 'D', 'F'])
  assert.equal(bloatGrade(null, 10), null)
})

test('a schedule window, overnight ones belonging to the day they start', () => {
  const at = (day: number, h: number, m = 0) => new Date(2026, 0, 4 + day, h, m) // 4 Jan 2026 is a Sunday
  const day = { days: '0', start: 9 * 60, stop: 17 * 60 }
  assert.deepEqual([at(0, 8, 59), at(0, 9), at(0, 16, 59), at(0, 17), at(1, 12)].map((d) => inWindow(day, d)), [false, true, true, false, false])
  const night = { days: '6', start: 22 * 60, stop: 6 * 60 }
  assert.deepEqual([at(6, 23), at(7, 5, 59), at(7, 6), at(6, 5), at(7, 23)].map((d) => inWindow(night, d)), [true, true, false, false, false])
})

test('privateIp and validIps', () => {
  for (const ip of ['192.168.1.1', '10.0.0.1', '172.31.0.1']) assert.equal(privateIp(ip, 'x'), ip)
  for (const ip of ['8.8.8.8', '127.0.0.1', '172.32.0.1', '192.168.1.1.evil.com', '192.168.1.999', 5]) assert.throws(() => privateIp(ip, 'x'), { code: 'invalid' }, String(ip))
  assert.deepEqual(validIps(['1.1.1.1', '8.8.8.8']), ['1.1.1.1', '8.8.8.8'])
  for (const v of [[], ['1.1.1.1', '8.8.8.8', '9.9.9.9'], ['dns.google'], '1.1.1.1']) assert.throws(() => validIps(v), { code: 'invalid' })
})

test('a blocked site is reduced to a plain domain or refused', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }) // a write wakes the poll loop, which would keep the process alive
  const sites: string[] = []
  session.driver = { setSiteBlocked: async (d: string) => void sites.push(d) } as never
  session.router = { id: 'r1' } as never
  await call('setSiteBlocked', { site: ' HTTPS://www.Example.com:8080/path?q=1 ', blocked: true })
  assert.deepEqual(sites, ['example.com'])
  for (const site of ['localhost', 'a b.com', '<script>.com', '']) await assert.rejects(call('setSiteBlocked', { site, blocked: true }), { code: 'invalid' }, site)
  await assert.rejects(call('reboot'), { code: 'unsupported' })
  await assert.rejects(call('constructor'), { code: 'unsupported' })
  session.driver = null
})
