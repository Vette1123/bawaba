import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
const { trusted } = await import('../server/main.ts')

const hosts = new Set(['localhost:4455', '127.0.0.1:4455'])
const req = (method: string, headers: Record<string, string> = {}) => trusted({ method, headers: { host: 'localhost:4455', ...headers } }, hosts)

test('a foreign or missing Host is refused (DNS rebinding)', () => {
  for (const host of ['evil.com', 'evil.com:4455', 'localhost:9999', '']) assert.equal(req('GET', { host }), false, host)
  assert.equal(trusted({ method: 'GET', headers: {} }, hosts), false)
})

test('cross-site requests are refused even for GET', () => {
  for (const site of ['cross-site', 'same-site']) assert.equal(req('GET', { 'sec-fetch-site': site, 'x-bawaba': '1' }), false, site)
})

test('a foreign Origin is refused', () => {
  for (const origin of ['https://evil.com', 'null', 'http://localhost:3000']) assert.equal(req('POST', { origin, 'x-bawaba': '1' }), false, origin)
})

test('a write without x-bawaba is refused', () => {
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(req(method, { origin: 'http://localhost:4455', 'sec-fetch-site': 'same-origin' }), false, method)
})

test('same-origin reads and writes pass', () => {
  assert.equal(req('GET'), true)
  assert.equal(req('GET', { 'sec-fetch-site': 'none' }), true)
  assert.equal(req('HEAD', { 'sec-fetch-site': 'same-origin' }), true)
  assert.equal(req('POST', { origin: 'http://localhost:4455', 'sec-fetch-site': 'same-origin', 'x-bawaba': '1' }), true)
})

test('the page opens from a link or after a certificate warning, but its data never does', () => {
  const nav = { host: 'localhost:4455', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
  const open = (url: string, headers = nav, method = 'GET') => trusted({ method, headers, url }, hosts)
  assert.equal(open('/'), true)
  assert.equal(open('/api/state'), false)
  assert.equal(open('//api/state'), false)
  assert.equal(open('/', { ...nav, 'sec-fetch-dest': 'iframe' }), false, 'not inside another site')
  assert.equal(open('/', { ...nav, host: 'evil.com' }), false)
  assert.equal(open('/', nav, 'POST'), false)
})
