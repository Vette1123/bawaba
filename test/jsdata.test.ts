import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ctorFields, objects, records, vars } from '../server/drivers/jsdata.ts'

test('reads constructor arguments, keeping quotes, commas and parentheses inside strings', () => {
  assert.deepEqual(objects(String.raw`new stDev("a,b", 'say "hi"', "it\'s )", 7, null)`, 'stDev'), [['a,b', 'say "hi"', "it's )", '7', 'null']])
})

test('decodes \\x and \\u escapes, including UTF-8 sent byte by byte', () => {
  assert.deepEqual(objects(String.raw`new D("My\x2dPhone", "\xd9\x85", "\u0645", "caf\xe9")`, 'D'), [['My-Phone', 'م', 'م', 'café']])
})

test('finds wanted constructors, also inside new Array(...)', () => {
  const t = 'var a = new Array(new USERDevice("1","x"), new Other("no"), new USERDeviceNew("2","y"), null);'
  assert.deepEqual(objects(t, 'USERDevice', 'USERDeviceNew'), [['1', 'x'], ['2', 'y']])
})

test('malformed input yields nothing instead of throwing', () => {
  for (const t of ['', 'new D(', 'new D("unterminated)', 'new D("a\\', 'new D(1, 2', 'var x = "open']) {
    assert.deepEqual(objects(t, 'D'), [])
    assert.deepEqual(vars(t), {})
    assert.deepEqual(records(t, 'D'), [])
  }
})

test('page text is never evaluated', () => {
  const g = globalThis as { pwned?: boolean }
  const t = 'var a = (globalThis.pwned = true); new D(globalThis.pwned=true, "${globalThis.pwned=true}")'
  assert.deepEqual(objects(t, 'D'), [['globalThis.pwned=true', '${globalThis.pwned=true}']])
  vars(t)
  records(t, 'D')
  assert.equal(g.pwned, undefined)
})

test('vars takes strings and numbers, first non-empty value wins', () => {
  const t = String.raw`var a = ''; var a = 'one'; var a = 'two'; var n = -5; var q = "x\x2dy"; var expr = foo();`
  assert.deepEqual(vars(t), { a: 'one', n: '-5', q: 'x-y' })
})

test('records use the page\'s own field order, else the fallback', () => {
  const t = 'function D(mac, name) {} new D("m1","n1") new D("m2")'
  assert.deepEqual(ctorFields(t, 'D'), ['mac', 'name'])
  assert.deepEqual(records(t, 'D', ['name', 'mac']), [{ mac: 'm1', name: 'n1' }, { mac: 'm2', name: '' }])
  assert.deepEqual(records('new D("a")', 'D', ['only']), [{ only: 'a' }])
  assert.deepEqual(ctorFields('new D()', 'D'), [])
})
