import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guessModel } from '../server/drivers/any.ts'
import type { Reply } from '../server/drivers/http.ts'
import { supportUrl } from '../web/src/lib/support.ts'

const page = (title: string, realm?: string) =>
  ({ status: 401, text: `<html><head><title>${title}</title></head></html>`, headers: realm ? { 'www-authenticate': `Basic realm="${realm}"` } : {} }) as unknown as Reply

test('a router is named after its own page and sign-in box', () => {
  assert.equal(guessModel(page('Archer C6')), 'Archer C6')
  assert.equal(guessModel(page('Login', 'NETGEAR R6220')), 'Login NETGEAR R6220')
  assert.equal(guessModel(page('Login')), '')
})

// Issue 16 arrived as "Router support: Authorization Failed index.htm", which names no router.
test('a page that turns us away, or a file name, is not a model', () => {
  assert.equal(guessModel(page('Authorization Failed', 'index.htm')), '')
  assert.equal(guessModel(page('403 Forbidden')), '')
  assert.equal(guessModel(page('401 Unauthorized', 'TP-LINK Wireless N Router WR841N')), 'TP-LINK Wireless N Router WR841N')
})

test('asking for support opens a report that asks which router it is', () => {
  const ask = (model: string) => new URL(supportUrl(model, 'Maker and model:')).searchParams
  assert.equal(ask('Archer C6').get('title'), 'Router support: Archer C6')
  assert.equal(ask('Router').get('title'), 'Router support: (model)')
  assert.equal(ask('Router').get('body'), 'Maker and model:')
})
