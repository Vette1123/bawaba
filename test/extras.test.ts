import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { signalGrade, signalScore } from '../web/src/lib/signal.ts'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-extras-'))
const { call } = await import('../server/calls.ts')
const { session } = await import('../server/session.ts')
const { ispOf, originQuery } = await import('../server/isp.ts')
const { agentFile } = await import('../server/startup.ts')
const { macDns, serviceFor, setMacDns } = await import('../server/tools/mac-dns.ts')
const { isp, say } = await import('../web/src/lib/say.ts')

test('the provider lookup sends only the network part of the address', () => {
  assert.equal(originQuery('197.34.56.78'), '0.56.34.197.origin.asn.cymru.com')
  assert.equal(ispOf('8452 | 197.34.0.0/15 | EG | afrinic | 2005-01-01'), 'we')
  assert.equal(ispOf('24835 36935 | 1.2.3.0/24 | EG | afrinic |'), 'vodafone')
  assert.equal(ispOf('15169 | 8.8.8.0/24 | US | arin |'), null)
  assert.equal(ispOf(''), null)
})

test('advice names the company behind the line, in both languages', () => {
  isp.id = 'we'
  assert.match(say('en', 'tool.tip.line'), /call 111\./)
  isp.id = 'vodafone'
  assert.match(say('en', 'tool.tip.line'), /call Vodafone\./)
  assert.match(say('ar', 'tool.tip.line'), /فودافون/)
  isp.id = null
  assert.match(say('en', 'tool.tip.line'), /call your internet company\./)
})

test('the start-up file names this copy of Bawaba and survives odd folder names', () => {
  const f = agentFile('/usr/local/bin/node', '/Users/x/R&D <old>', { PORT: '4500', BAWABA_DATA: undefined })
  assert.match(f, /<string>\/Users\/x\/R&amp;D &lt;old&gt;\/server\/main\.ts<\/string>/)
  assert.match(f, /<key>PORT<\/key><string>4500<\/string>/)
  assert.doesNotMatch(f, /BAWABA_DATA/)
})

const ORDER = `An asterisk (*) denotes that a network service is disabled.
(1) USB 10/100 LAN
(Hardware Port: USB 10/100 LAN, Device: en7)

(2) Wi-Fi
(Hardware Port: Wi-Fi, Device: en0)
`
/** A Mac on Wi-Fi whose DNS can be read and set. */
const mac = (refuse = false) => {
  let dns: string[] = []
  const set: string[][] = []
  return {
    set, run: async (cmd: string, args: string[]) => {
      if (cmd.endsWith('route')) return { code: 0, out: '   route to: default\n  interface: en0\n' }
      if (args[0] === '-listnetworkserviceorder') return { code: 0, out: ORDER }
      if (args[0] === '-getdnsservers') return { code: 0, out: dns.length ? dns.join('\n') : "There aren't any DNS Servers set on Wi-Fi." }
      if (args[0] === '-setdnsservers') { set.push(args); if (!refuse) dns = args[2] === 'Empty' ? [] : args.slice(2) }
      return { code: 0, out: '' }
    },
  }
}

test('DNS for this Mac goes to the connection in use, and back to the router', async () => {
  assert.equal(serviceFor(ORDER, 'en7'), 'USB 10/100 LAN')
  assert.equal(serviceFor(ORDER, 'en9'), null)
  const m = mac()
  assert.deepEqual(await macDns(m.run), { service: 'Wi-Fi', servers: [] })
  assert.deepEqual((await setMacDns(['1.1.1.1', '1.0.0.1'], m.run, async () => true))?.servers, ['1.1.1.1', '1.0.0.1'])
  assert.deepEqual((await setMacDns([], m.run, async () => assert.fail('nothing to test')))?.servers, [])
  assert.deepEqual(m.set, [['-setdnsservers', 'Wi-Fi', '1.1.1.1', '1.0.0.1'], ['-setdnsservers', 'Wi-Fi', 'Empty']])
})

test('a DNS that does not answer is never set, and a refusal by macOS is reported', async () => {
  const m = mac()
  await assert.rejects(setMacDns(['10.9.9.9'], m.run, async () => false), { code: 'rejected' })
  assert.equal(m.set.length, 0)
  await assert.rejects(setMacDns(['1.1.1.1'], mac(true).run, async () => true), { code: 'rejected' })
})

test('signal score weighs clearness over strength and copes with missing numbers', () => {
  assert.equal(signalScore({ rsrpDbm: -80, sinrDb: 20 }), 100)
  assert.equal(signalScore({ rsrpDbm: -130, sinrDb: -9 }), 0)
  assert.ok(signalScore({ rsrpDbm: -110, sinrDb: 18 })! > signalScore({ rsrpDbm: -85, sinrDb: 0 })!)
  assert.equal(signalScore({ bars: 5 }), 100)
  assert.equal(signalScore({}), null)
  assert.equal(signalScore(undefined), null)
  assert.deepEqual([90, 50, 30, 5].map(signalGrade), ['great', 'good', 'fair', 'weak'])
})

test('new router settings are checked before they reach the router', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }) // a write wakes the poll loop, which would keep the process alive
  const seen: unknown[] = []
  const take = (name: string) => async (...a: unknown[]) => void seen.push([name, ...a])
  session.driver = { setWifiHours: take('setWifiHours'), setDmz: take('setDmz'), setDdns: take('setDdns') } as never
  session.router = { id: 'r1' } as never
  await call('setWifiHours', { enabled: true, start: 60, stop: 360, days: '06' })
  await call('setDmz', { enabled: false, ip: '' })
  await call('setDdns', { enabled: true, provider: 'no-ip', host: 'home.example.net', username: 'someone', providers: ['x'] })
  assert.deepEqual(seen, [
    ['setWifiHours', { enabled: true, start: 60, stop: 360, days: '06' }],
    ['setDmz', { enabled: false, ip: '' }], ['setDdns', { enabled: true, provider: 'no-ip', host: 'home.example.net', username: 'someone' }],
  ])
  for (const [method, args] of [
    ['setWifiHours', { enabled: true, start: 60, stop: 60, days: '06' }], ['setWifiHours', { enabled: true, start: 60, stop: 1440, days: '06' }], ['setWifiHours', { enabled: true, start: 60, stop: 90, days: '7' }],
    ['setDmz', { enabled: true, ip: '' }], ['setDmz', { enabled: true, ip: '1.2.3.4' }], ['setDdns', { enabled: true, provider: 'no-ip', host: '', username: 'someone' }],
  ] as [string, Record<string, unknown>][]) await assert.rejects(call(method, args), { code: 'invalid' }, JSON.stringify(args))
  assert.equal(seen.length, 3)
  session.driver = null
})

test('a phone cannot open the door to AI apps or change what starts on the Mac', async () => {
  const { api, MAC_ONLY } = await import('../server/mac.ts')
  assert.ok(MAC_ONLY.has('POST /trust'))
  for (const body of [{ ai: 'full' }, { atLogin: true }, { atLogin: false }]) assert.throws(() => (api['POST /settings'] as (a: object, who: object) => unknown)(body, { phone: 1 }), { code: 'invalid' })
  assert.throws(() => (api['POST /settings'] as (a: object, who: object) => unknown)({ atLogin: 'yes' }, {}), { code: 'invalid' })
})
