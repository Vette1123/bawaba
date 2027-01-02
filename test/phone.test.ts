import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
process.env.PORT = '46550'
// What `vite build` copies as it is, so these tests need no build first.
process.env.BAWABA_DIST = join(import.meta.dirname, '../web/public')
const phone = await import('../server/phone.ts')
const { answer } = await import('../server/main.ts')
const { db } = await import('../server/db.ts')
// A failed check must not leave the port open: the run would never end.
after(() => phone.setPhone(false))

test('a pairing code works once, expires, and dies after five wrong tries', () => {
  const { code } = phone.newCode()
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/)
  assert.match(phone.pair(`${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`, 'x'), /^[0-9a-f]{64}$/)
  assert.throws(() => phone.pair(code, 'x'), /wrong or too old/)
  assert.throws(() => phone.pair(phone.newCode(0).code, 'x'), /wrong or too old/)
  const next = phone.newCode().code
  for (let i = 0; i < 5; i++) assert.throws(() => phone.pair('AAAAAAAA', 'x'))
  assert.throws(() => phone.pair(next, 'x'), /wrong or too old/)
})

test('the installed app takes over the phone it was added from, once', () => {
  const token = phone.pair(phone.newCode().code, 'x')
  const cookie = (t: string) => ({ headers: { cookie: `bawaba=${t}` }, socket: { remoteAddress: '192.168.1.9' } }) as never
  const id = phone.whoIs(cookie(token))!.phone!
  const { key } = phone.newMove(id)
  const app = phone.move(key)
  assert.equal(phone.whoIs(cookie(app))?.phone, id)
  assert.equal(phone.whoIs(cookie(token)), null, 'Safari no longer has access')
  assert.throws(() => phone.move(key), /wrong or too old/)
  assert.throws(() => phone.move(phone.newMove(id, Date.now() - 90_000_000).key), /wrong or too old/)
  const late = phone.newMove(id).key
  phone.unpair(id)
  assert.throws(() => phone.move(late), /wrong or too old/, 'an unpaired phone cannot come back')
})

test('only home addresses reach the phone port', () => {
  for (const ip of ['192.168.1.7', '10.0.0.2', '172.20.1.1', '127.0.0.1', 'fe80::1', 'fd00::2']) assert.ok(phone.isHomeAddress(ip), ip)
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1', '']) assert.equal(phone.isHomeAddress(ip), false, ip)
})

test('over real HTTPS: strangers get nothing, a paired phone gets in, an unpaired one is out at once', async () => {
  phone.setPhone(true)
  phone.startPhone(answer(true))
  const name = phone.localName(), port = 46552
  await new Promise((r) => setTimeout(r, 300))
  const ca = readFileSync(phone.CA_FILE)
  const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((ok, no) => {
    const q = https.request({ host: '127.0.0.1', port, servername: name, ca, method, path, headers: { host: `${name}:${port}`, 'x-bawaba': '1', ...headers } }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ok({ status: r.statusCode!, headers: r.headers, body: b })) })
    q.on('error', no); q.end(body ? JSON.stringify(body) : undefined)
  })
  for (const odd of ['//', '/%']) assert.equal((await ask('GET', odd)).status, 400, 'a malformed address is refused and the app goes on')
  assert.equal((await ask('GET', '/api/state')).status, 401)
  assert.equal((await ask('GET', '/api/state', { cookie: `bawaba=${'0'.repeat(64)}` })).status, 401)
  assert.equal((await ask('GET', '/api/state', { host: 'localhost:46550' })).status, 403, 'a phone cannot pose as the Mac')
  assert.equal((await ask('POST', '/api/pair', {}, { code: 'AAAAAAAA' })).status, 400)
  const paired = await ask('POST', '/api/pair', {}, { code: phone.newCode().code, name: 'Test phone' })
  const set = String(paired.headers['set-cookie'])
  assert.match(set, /HttpOnly; Secure; SameSite=Strict/)
  let cookie = set.split(';')[0]!
  const state = await ask('GET', '/api/state', { cookie })
  assert.equal(state.status, 200)
  assert.deepEqual([JSON.parse(state.body).nativeKey, JSON.parse(state.body).locked], ['', false])
  for (const [m, p] of [['POST', '/api/phone/code'], ['GET', '/api/phone'], ['POST', '/api/settings/app-lock']] as const) assert.equal((await ask(m, p, { cookie }, m === 'POST' ? {} : undefined)).status, 403, p)
  assert.equal((await ask('GET', '/manifest.webmanifest')).body.includes('?app='), false, 'a stranger gets no key')
  const key = JSON.parse((await ask('GET', '/manifest.webmanifest', { cookie })).body).start_url.split('app=')[1]
  const moved = await ask('POST', '/api/pair', {}, { app: key })
  assert.equal(moved.status, 200)
  assert.equal((await ask('GET', '/api/state', { cookie })).status, 401, 'the pairing moved')
  cookie = String(moved.headers['set-cookie']).split(';')[0]!
  assert.equal((await ask('POST', '/api/refresh', { cookie, 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await ask('POST', '/api/phone/forget', { cookie }, {})).status, 200)
  assert.equal((await ask('GET', '/api/state', { cookie })).status, 401)
  phone.setPhone(false)
  await assert.rejects(ask('GET', '/api/state'))
})

test('secrets on disk: keys are private and no token is stored', () => {
  for (const f of ['phone-ca.key', 'phone.key']) assert.equal(statSync(join(process.env.BAWABA_DATA!, f)).mode & 0o777, 0o600)
  const token = phone.pair(phone.newCode().code, 'x')
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM phones').all()).includes(token), false)
})
