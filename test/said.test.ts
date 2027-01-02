import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { exact, inArabic, KINDS } from '../web/src/lib/said.ts'
import { isKey, say } from '../web/src/lib/say.ts'

const dir = join(import.meta.dirname, '../server')
const server = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n').replaceAll("\\'", "'")

test('whatever the server refuses, there is an Arabic sentence for it', () => {
  const codes = new Set([...server.matchAll(/new RouterError\(\s*'(\w+)'/g)].map((m) => m[1]!))
  assert.ok(codes.size > 10)
  for (const m of server.matchAll(/\bcode: '(\w+)', message/g)) codes.add(m[1]!)
  assert.ok(codes.has('app_locked'))
  assert.deepEqual([...codes, 'internal'].filter((c) => !isKey(`error.${c}`) && !KINDS[c]), [])
  const whys = [...server.matchAll(/new RouterError\('(\w+)',[^\n]*?\bwhy: '(\w+)'/g)].map((m) => `error.${m[1]}.${m[2]}`)
  assert.ok(whys.length > 5)
  assert.deepEqual(whys.filter((k) => !isKey(k)), [])
})

test('a translated sentence is still one the server says', () => {
  assert.deepEqual([...exact.keys()].filter((en) => !server.includes(en)), [])
  for (const ar of [...exact.values(), ...Object.values(KINDS)]) assert.match(ar, /^[^a-z]*[\u0600-\u06FF]/, ar)
})

test('the exact sentence wins, and a new one still reads as Arabic', () => {
  assert.match(inArabic('invalid', 'Enter a site like example.com.'), /example\.com/)
  assert.equal(inArabic('rejected', 'Something a driver will say one day.'), KINDS.rejected)
  assert.match(inArabic('whatever', 'x is not a function'), /^حصلت مشكلة هنا/, 'a page that broke is not in the log')
  assert.match(say('en', 'error.unreachable.speed'), /speed test server/)
})
