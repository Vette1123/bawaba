import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'

// What must still hold after something went wrong halfway.
process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
process.env.PORT = '46560'
const { db, runs, saveRun, setting } = await import('../server/db.ts')
const { emit, everyPoll, session, wake } = await import('../server/session.ts')
const { answer } = await import('../server/main.ts')
const { api } = await import('../server/api.ts')
const { appLock } = await import('../server/applock.ts')
const { apply, history } = await import('../server/assistant.ts')
const { exchange } = await import('../server/os.ts')
const phone = await import('../server/phone.ts')
const { RouterError } = await import('../server/drivers/types.ts')
const native = await import('../server/native.ts')

const wire = { wan: [] as (object | Error)[], set: async (_id: string, _v: string) => {} }
beforeEach(() => {
  for (const t of ['usage', 'devices', 'settings', 'actions', 'runs']) db.exec(`DELETE FROM ${t}`)
  setting.set('notifications', false)
  session.driver = {
    family: 'fake', login: async () => {}, logout: async () => {}, info: async () => ({}), devices: async () => [],
    wan: async () => { const w = wire.wan.shift() ?? {}; if (w instanceof Error) throw w; return w },
    toggles: async () => [{ id: 'upnp', value: 'on' }], setToggle: (id: string, v: string) => wire.set(id, v),
  } as never
  session.router = { id: 'r', host: '127.0.0.1', family: 'fake', model: 'Fake', name: null, pin: null, username: null, last_used: 0 }
  session.snapshot = null
})
const listen = async <T extends net.Server>(s: T) => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return (s.address() as AddressInfo).port }
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('a line counter that was missing once does not count its whole life as one hour', async () => {
  const total = () => (db.prepare("SELECT coalesce(sum(rx), 0) AS n FROM usage WHERE mac = ''").get() as { n: number }).n
  wire.wan = [new Error('busy'), { connected: true, rxBytes: 500e9, txBytes: 40e9 }, { connected: true, rxBytes: 500e9 + 1000, txBytes: 40e9 }]
  await session.poll(); await pause(5)
  await session.poll(); await pause(5)
  assert.equal(total(), 0)
  assert.equal(session.snapshot!.wan!.rxBps, undefined, 'a speed nobody measured is not shown')
  await session.poll()
  assert.equal(total(), 1000, 'from then on it counts')
})

test('a write that fails halfway leaves nothing behind, and the next one works', async () => {
  const { atomic } = await import('../server/db.ts')
  assert.throws(() => atomic(() => { setting.set('half', 1); db.exec('INSERT INTO nowhere VALUES (1)') }), /nowhere/)
  assert.equal(setting.get('half', 0), 0)
  atomic(() => setting.set('whole', 1))
  assert.equal(setting.get('whole', 0), 1)
})

test('a wake-up during a run is not lost', async () => {
  session.driver = null
  let ran = 0
  everyPoll(async () => { ran++; await pause(60) })
  wake(); await pause(20); wake()
  // Without it the second run is a minute away.
  for (let i = 0; ran < 2 && i < 150; i++) await pause(100)
  assert.equal(ran, 2)
})

/** How often the router is asked in this much time, with someone watching or not. */
async function busy(ms: number, count: () => number) { wake(); await pause(400); const from = count(); await pause(ms); return count() - from }

test('a daily time that is used up and lifted by hand does not keep the router busy', async () => {
  let reads = 0
  const KID = '00:00:5E:00:53:02', now = new Date()
  session.driver = { ...session.driver, setBlocked: async () => {}, devices: async () => { reads++; return [{ mac: KID, ip: '192.168.1.3', hostname: 'kid', band: '5', online: true, blocked: false }] } } as never
  db.prepare('INSERT INTO allowances (router, mac, minutes) VALUES (?, ?, 1)').run('r', KID)
  db.prepare('INSERT INTO usage (router, mac, hour, online_sec) VALUES (?, ?, ?, 600)').run('r', KID, Math.floor(now.getTime() / 3_600_000))
  db.prepare("INSERT INTO passes VALUES ('r', ?, 'allowance', ?)").run(KID, now.getTime() + 3_600_000)
  try { assert.ok(await busy(600, () => reads) <= 1, 'it waits for its next look') } finally { for (const t of ['allowances', 'passes']) db.exec(`DELETE FROM ${t}`) }
})

test('a router that refuses to let a device back in is asked again later, not without a pause', async () => {
  let writes = 0
  session.driver = { ...session.driver, setBlocked: async () => { writes++; throw new RouterError('rejected', 'no') } } as never
  db.prepare("INSERT INTO blocks VALUES ('r', '00:00:5E:00:53:02', 'pause', ?)").run(Date.now() - 1000)
  try {
    assert.ok(await busy(600, () => writes) <= 1)
    assert.ok(writes >= 1, 'it did try')
  } finally { db.exec('DELETE FROM blocks') }
})

test('the speed history is this router’s own', async () => {
  saveRun('other', 'speed', { down: 1 }); saveRun('r', 'speed', { down: 2 })
  assert.deepEqual(await api['GET /speed']!({}, {}), [{ down: 2 }])
})

test('forgetting a router forgets what the assistant did to it', async () => {
  for (const r of ['r', 'x']) db.prepare("INSERT INTO actions (router, at, finding, by, data, undo, result) VALUES (?, 1, 'f', 'user', '{}', NULL, 'applied')").run(r)
  saveRun('x', 'dns', {})
  await session.forget('x')
  assert.deepEqual([history('x').length, history('r').length, runs('x', 'dns').length], [0, 1, 0])
})

test('a fix that cuts the router off is on record, and can still be undone', async () => {
  const host = session.router!.host
  // 192.0.2.1 is nobody's address, so after the change the router no longer answers, and neither does the undo.
  wire.set = async (_id, v) => { if (v === 'on') throw new Error('gone'); session.router = { ...session.router!, host: '192.0.2.1' } }
  const f = { key: 'k', id: 'upnp', data: {}, action: { method: 'setToggle', args: { id: 'upnp', value: 'off' }, impact: 'none' } }
  setting.set('report:r', { at: 1, score: 1, findings: [f] })
  await assert.rejects(apply('k', 'assistant'), /gone/)
  session.router = { ...session.router!, host }
  const [row] = history('r') as unknown as { finding: string; result: string; canUndo: boolean }[]
  assert.deepEqual([row?.finding, row?.result, row?.canUndo], ['upnp', 'stuck', true])
})

test('locking Bawaba ends what is already open', async () => {
  const server = http.createServer(answer(false)), port = await listen(server)
  try {
    const [res] = await once(http.get({ host: '127.0.0.1', port, path: '/api/stream', headers: { host: 'localhost:46560' } }), 'response') as [http.IncomingMessage]
    let got = ''
    res.on('data', (d) => (got += d))
    emit('snapshot', { n: 'before' }); await pause(30)
    setting.set('appLock', true); appLock.lock()
    emit('snapshot', { n: 'after' })
    await once(res, 'end', { signal: AbortSignal.timeout(2000) })
    assert.match(got, /before/)
    assert.doesNotMatch(got, /after/)
  } finally { server.close(); server.closeAllConnections() }
})

test('the router’s own page: an odd header is dropped, and half a page ends', async () => {
  const say = { text: '' }
  const router = net.createServer((s) => { s.on('error', () => {}); s.once('data', () => { s.write(say.text); setTimeout(() => s.destroy(), 50) }) }), from = await listen(router)
  const front = http.createServer((_q, res) => void http.get({ port: from, agent: false, insecureHTTPParser: true }, (r) => native.relay(r, res, 'http://localhost:1'))), port = await listen(front)
  try {
    say.text = 'HTTP/1.1 200 OK\r\nX-Odd: a\x01b\r\nX-Good: yes\r\nContent-Length: 2\r\n\r\nok'
    const r = await fetch(`http://127.0.0.1:${port}`)
    assert.deepEqual([r.status, r.headers.get('x-odd'), r.headers.get('x-good'), await r.text()], [200, null, 'yes', 'ok'])
    say.text = 'HTTP/1.1 200 OK\r\nContent-Length: 999\r\n\r\nhalf'
    await assert.rejects(fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(3000) }).then((x) => x.text()), (e: Error) => e.name !== 'TimeoutError')
  } finally { for (const s of [front, router]) s.close(); front.closeAllConnections() }
})

test('a router that answers a byte at a time is given up after a minute', async (t) => {
  const router = net.createServer((s) => { s.on('error', () => {}); s.write('HTTP/1.1 200 OK\r\nContent-Length: 999\r\n\r\n'); const drip = setInterval(() => s.write('.'), 20); s.on('close', () => clearInterval(drip)) })
  const port = await listen(router)
  const real = setTimeout
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const asked = exchange({ host: '127.0.0.1', port, path: '/', method: 'GET', headers: {}, secure: false, timeoutMs: 500, onPin: () => {} } as never)
  const gaveUp = assert.rejects(asked, { code: 'unreachable' })
  await new Promise((r) => real(r, 100))
  t.mock.timers.tick(60_000)
  await gaveUp
  router.close()
})

test('phone access without a certificate says so, and is off at the next start', () => {
  // A half-written authority: it is there, and openssl cannot use it.
  writeFileSync(phone.CA_FILE, '')
  assert.throws(() => phone.setPhone(true))
  assert.equal(phone.phoneOn(), false)
})

test('closing the Terminal window is a way to quit, not a crash', { timeout: 20_000 }, async () => {
  const app = spawn(process.execPath, [join(import.meta.dirname, '../server/main.ts')], { env: { ...process.env, PORT: '46570', BAWABA_DATA: mkdtempSync(join(tmpdir(), 'bawaba-')) }, stdio: ['ignore', 'pipe', 'inherit'] })
  await once(app.stdout, 'data')
  app.kill('SIGHUP')
  assert.deepEqual(await once(app, 'exit'), [0, null])
})
