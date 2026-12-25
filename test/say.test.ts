import assert from 'node:assert/strict'
import test from 'node:test'
import { dict, type Key } from '../web/src/lib/dict.ts'
import { inApp, say } from '../web/src/lib/say.ts'

test('counts read naturally in both languages', () => {
  const g = (lang: 'en' | 'ar', outages: number) => say(lang, 'home.gate.summary', { outages, ms: 58 })
  assert.match(g('en', 0), /^No outages/)
  assert.match(g('en', 1), /^1 outage,/)
  assert.match(g('en', 2), /^2 outages,/)
  assert.match(g('ar', 0), /^مفيش انقطاعات/)
  assert.match(g('ar', 1), /^انقطاع واحد/)
  assert.match(g('ar', 2), /^انقطاعين/)
  assert.match(g('ar', 5), /^5 انقطاعات/)
  assert.match(g('ar', 40), /^40 انقطاع\./)
})

test('missing values become a dash, unknown keys pass through', () => {
  assert.match(say('en', 'home.gate.summary', { outages: 1 }), /– ms/)
  assert.equal(say('en', 'not.a.key'), 'not.a.key')
})

test('both languages use the same values in every phrase', () => {
  const names = (s: string) => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort().join()
  for (const [key, [en, ar]] of Object.entries(dict)) assert.equal(names(ar), names(en), key)
})

test('the app has its own words where a line speaks of a Mac, and only the same values', () => {
  const holes = (s: string) => new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))
  const own = Object.keys(dict).filter((k) => k.endsWith('.app'))
  assert.ok(own.length > 20)
  for (const k of own) {
    const base = dict[k.slice(0, -4) as Key]
    assert.ok(base, `${k} replaces nothing`)
    for (const l of [0, 1]) for (const h of holes(dict[k as Key][l]!)) assert.ok(holes(base[l]!).has(h), `${k} uses {${h}}, which nobody fills in`)
  }
  assert.match(say('en', 'dev.self'), /Mac/)
  inApp()
  assert.equal(say('en', 'dev.self'), 'This phone')
  assert.equal(say('ar', 'dev.self'), 'الموبايل ده')
})
