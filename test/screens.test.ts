import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement as h, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

// The real screens, drawn to text without a browser.
Object.assign(globalThis, { location: new URL('http://localhost/'), localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) })
const vite = await createServer({ configFile: join(import.meta.dirname, '../vite.config.ts'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
after(() => vite.close())
const load = (file: string) => vite.ssrLoadModule(`/src/${file}`)
const [{ I18nProvider }, { queryClient }, { QueryClientProvider }] = await Promise.all([load('lib/i18n.tsx'), load('lib/api.ts'), import('@tanstack/react-query')])
const draw = (screen: ReactNode) => renderToStaticMarkup(h(I18nProvider as ComponentType<{ children: ReactNode }>, null, h(QueryClientProvider, { client: queryClient, children: screen })))

test('a reading that is not known leaves no empty row, and a zero stays', async () => {
  const { Facts } = await load('components/bits.tsx')
  const html = draw(h(Facts, { rows: [['MAC', false], ['Connection', null], ['IP', '192.168.1.28'], ['Errors', 0]] }))
  assert.doesNotMatch(html, /MAC|Connection/)
  assert.match(html, /IP.*192\.168\.1\.28.*Errors.*>0</)
})

test('a router watched without a password never says "Signed in"', async () => {
  const { RouterList } = await load('components/routers.tsx')
  const list = (family: string) => draw(h(RouterList, { lost: false, state: { active: 'r', routers: [{ id: 'r', host: '192.168.1.1', family, model: 'DN8245V-56', name: null, here: true, saved: true, last_used: Date.now() }] } }))
  assert.match(list('huawei-ont'), /Signed in/)
  assert.doesNotMatch(list('any'), /Signed in/)
  assert.match(list('any'), /In use/)
})

test('the settings page links to the privacy policy', async () => {
  const { Policy } = await load('pages/settings.tsx')
  assert.match(draw(h(Policy)), /href="https:\/\/bawaba\.mohamedgado\.com\/privacy\/"[^>]*>Privacy policy</)
})
