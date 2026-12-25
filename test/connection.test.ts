import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import https from 'node:https'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { TLSSocket } from 'node:tls'
import { RouterHttp } from '../server/drivers/http.ts'
import type { RouterError } from '../server/drivers/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'bawaba-tls-'))
function selfSigned(name: string) {
  const key = join(dir, `${name}.key`), cert = join(dir, `${name}.crt`)
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-keyout', key, '-out', cert], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
  return { key: readFileSync(key), cert: readFileSync(cert) }
}

/** A router that closes every connection, like the real ones, and counts how many had to be set up from nothing. */
function router(name: string) {
  const seen = { full: 0, resumed: 0, bodies: [] as string[] }
  const server = https.createServer({ ...selfSigned(name), maxVersion: 'TLSv1.2' }, (req, res) => {
    let body = ''
    req.on('data', (d) => (body += d)).on('end', () => { seen.bodies.push(body); res.writeHead(200, { Connection: 'close' }).end('ok') })
  })
  server.on('secureConnection', (s: TLSSocket) => { if (s.isSessionReused()) seen.resumed++; else seen.full++ })
  after(() => server.close())
  return new Promise<{ port: number; seen: typeof seen }>((r) => server.listen(0, '127.0.0.1', () => r({ port: (server.address() as AddressInfo).port, seen })))
}

test('only the first request pays for a new secure connection', async () => {
  const { port, seen } = await router('home')
  let pin = ''
  const http = new RouterHttp('127.0.0.1', { secure: true, port, onPin: (p) => (pin = p) })
  for (let i = 0; i < 4; i++) assert.equal((await http.request('/')).text, 'ok')
  assert.match(pin, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
  assert.deepEqual([seen.full, seen.resumed], [1, 3])
})

test('another certificate at the same address never sees the password', async () => {
  const { port, seen } = await router('friend')
  const http = new RouterHttp('127.0.0.1', { secure: true, port, pin: 'AA:BB' })
  for (let i = 0; i < 2; i++) {
    await assert.rejects(http.request('/', { form: { password: 'secret' } }), (e: RouterError) => e.code === 'cert_changed')
  }
  assert.deepEqual([seen.bodies, seen.resumed], [[], 0])
})

test('a router too old for safe renegotiation is still let in', async () => {
  // TLS 1.2 ServerHello without the renegotiation extension, which is what the ZTE H-series sends. Then it hangs up.
  const hello = Buffer.concat([Buffer.from([2, 0, 0, 38, 3, 3]), Buffer.alloc(32, 7), Buffer.from([0, 0xc0, 0x2f, 0])])
  const server = createServer((s) => { s.on('error', () => {}); s.once('data', () => s.end(Buffer.concat([Buffer.from([22, 3, 3, 0, hello.length]), hello]))) })
  after(() => server.close())
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const http = new RouterHttp('127.0.0.1', { secure: true, port: (server.address() as AddressInfo).port })
  // Hanging up is the server's doing here. A refusal of ours would say EPROTO or ERR_SSL_UNSAFE_LEGACY_RENEGOTIATION_DISABLED.
  await assert.rejects(http.request('/'), (e: RouterError) => { assert.equal(e.detail.cause, 'ECONNRESET'); return true })
})
