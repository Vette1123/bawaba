import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement as h, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

// The real screens, drawn to text without a browser. In English, whatever language this computer is in.
Object.assign(globalThis, { location: new URL('http://localhost/'), localStorage: { getItem: (k: string) => (k === 'lang' ? 'en' : null), setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) })
const serve = (define = {}) => createServer({ define, configFile: join(import.meta.dirname, '../vite.config.ts'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
const vite = await serve()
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

test('an address keeps every character, and a narrow row breaks it only between two numbers', async () => {
  const { DeviceName } = await load('components/device.tsx')
  const row = (ip: string) => draw(h(DeviceName, { device: { name: 'TV', hostname: '', ip, mac: '', band: 'unknown', online: true, blockedBy: [] } })).match(/class="ltr">(.*?)<\/span>/)![1]!
  assert.equal(row('192.168.1.204'), '192.<wbr/>168.<wbr/>1.<wbr/>204<wbr/>')
  assert.equal(row('fe80::1').replaceAll('<wbr/>', ''), 'fe80::1')
})

test('a router watched without a password never says "Signed in"', async () => {
  const { RouterList } = await load('components/routers.tsx')
  const list = (family: string) => draw(h(RouterList, { lost: false, state: { active: 'r', routers: [{ id: 'r', host: '192.168.1.1', family, model: 'DN8245V-56', name: null, here: true, saved: true, last_used: Date.now() }] } }))
  assert.match(list('huawei-ont'), /Signed in/)
  assert.doesNotMatch(list('any'), /Signed in/)
  assert.match(list('any'), /In use/)
})

test('a saved router that is only watched keeps a way to sign in from the list', async () => {
  const { RouterList } = await load('components/routers.tsx')
  const list = (over: object) => draw(h(RouterList, { lost: false, state: { active: 'r', routers: [{ id: 'r', host: '192.168.1.1', family: 'huawei-ont', model: 'DN8245V-56', name: null, here: true, watching: true, saved: true, refused: false, last_used: Date.now(), ...over }] } }))
  for (const over of [{}, { refused: true }, { saved: false }]) assert.equal(list(over).match(/Sign in</g)?.length, 1, JSON.stringify(over))
  assert.doesNotMatch(list({ watching: false }), /Sign in</)
})

test('the settings page links to the privacy policy', async () => {
  const { Policy } = await load('pages/settings.tsx')
  assert.match(draw(h(Policy)), /href="https:\/\/bawaba\.mohamedgado\.com\/privacy\/"[^>]*>Privacy policy</)
})

test('the event log names the device and the network, also in lines from before it kept them', async () => {
  const { Log } = await load('pages/log.tsx')
  const at = new Date(2026, 0, 1, 17, 30).getTime(), mac = 'AA:BB:CC:DD:EE:02'
  queryClient.setQueryData(['/events?limit=500'], [
    { id: 5, at, kind: 'renamed', data: { mac, was: 'Hisense', name: 'Living room' } }, { id: 4, at, kind: 'setLimit', data: { mac, name: 'Living room', by: 'user' } },
    { id: 3, at, kind: 'setWifi', data: { id: '1', name: 'Home1', by: 'user' } }, { id: 2, at, kind: 'setWifi', data: { id: '1', by: 'user' } }, { id: 1, at, kind: 'renamed', data: { mac, name: 'TV' } },
    { id: 9, at, kind: 'setToggle', data: { id: 'led', value: '0', by: 'user' } }, { id: 8, at, kind: 'setToggle', data: { id: 'firewall', value: 'High', by: 'user' } }, { id: 7, at, kind: 'setDmz', data: { enabled: true, ip: '192.168.1.9', by: 'user' } },
  ])
  const html = draw(h(Log))
  for (const line of ['Hisense is now called Living room', 'Speed limit of Living room changed', 'Settings of the Wi-Fi Home1 changed', 'Wi-Fi settings changed', `${mac} is now called TV`, '5:30 pm', 'Turned off “Router lights”', 'Changed “Firewall level”', 'DMZ turned on for 192.168.1.9']) assert.ok(html.includes(line), line)
  assert.doesNotMatch(html, /Unnamed|undefined/)
})

test('the form for another router is in the address, so the back button can close it', async () => {
  const { Connect } = await load('pages/connect.tsx')
  const state = { active: null as string | null, gateway: '192.168.8.1', auto: null, settings: {}, routers: [{ id: 'r', host: '192.168.1.1', family: 'zte', model: 'H188A', name: null, username: 'admin', here: true, saved: true, last_used: Date.now() }] }
  const at = (hash: string) => { location.hash = hash; return draw(h(Connect, { state })) }
  assert.doesNotMatch(at('#/home'), /id="pw"/)
  assert.match(at('#/connect/new'), /id="pw"/)
  // On the Wi-Fi of a router that is here already, nothing asks for its password again.
  state.gateway = '192.168.1.1'
  assert.match(at('#/connect/new'), /You already have .*H188A.*id="host"|id="host".*You already have .*H188A/)
  assert.doesNotMatch(at('#/connect/new'), /id="pw"/)
  assert.match(at('#/connect/new'), /Sign in to .*H188A.*This is a different router.*Go on without the password/)
  state.active = 'r'
  assert.doesNotMatch(at('#/connect/new'), /Sign in to|Go on without the password/)
  location.hash = ''
})

test('a saved password that waits for the owner’s word is one tap away, with no list and no form', async () => {
  const { Connect } = await load('pages/connect.tsx')
  const router = { id: 'r', host: '192.168.1.1', family: 'huawei-ont', model: 'DN8245V-56', name: 'Home', username: 'admin', here: true, saved: true, refused: false, last_used: Date.now() }
  const page = draw(h(Connect, { state: { active: null, gateway: '192.168.1.1', auto: { id: 'r', trying: false, code: 'unsure' }, settings: {}, routers: [router] } }))
  assert.match(page, /Is this your own Wi-Fi\?.*Home.*always sign in here.*only this time/)
  assert.doesNotMatch(page, /id="pw"|<li/)
  // From any other page the question has its own address. A refused password has nothing to ask about.
  const opened = (state: object) => {
    location.hash = '#/connect/r'
    try { return draw(h(Connect, { state: { active: 'r', gateway: '192.168.1.1', auto: null, settings: {}, routers: [{ ...router, ...state }] } })) } finally { location.hash = '' }
  }
  assert.match(opened({}), />Back<.*Is this your own Wi-Fi\?/)
  assert.match(opened({ refused: true }), /id="pw"/)
  assert.match(opened({ saved: false }), /id="pw"/)
})

test('a session that waits for the owner’s word shows a way to give it', async () => {
  const { contact } = await load('components/bits.tsx')
  assert.equal(contact({ code: 'unsure' }), 'connect.unsure')
  const { Home } = await load('pages/home.tsx')
  const home = (code: string) => draw(h(Home, { state: { active: 'r', routers: [], settings: {} }, snapshot: { at: Date.now(), router: { model: 'M', host: '192.168.1.1' }, devices: [], error: { code, message: '' } } }))
  Object.assign(globalThis, { window: globalThis })
  try {
    assert.match(home('unsure'), /Is this your own Wi-Fi\?.*Sign in again</)
    assert.doesNotMatch(home('unreachable'), /Sign in again</)
  } finally { delete (globalThis as { window?: unknown }).window }
})

test('the question about the Wi-Fi never takes the place of a sign-in that is under way', async () => {
  const { inDoubt } = await load('pages/connect.tsx')
  const r = { id: 'r', family: 'zte', saved: true, refused: false }, asks = (tried?: object, code?: string) => !!inDoubt([r], 'r', null, tried, code)
  assert.ok(asks(), 'opened to ask')
  assert.ok(asks({ by: 'saved', router: r, again: true, sure: true }), 'the answer is on its way')
  assert.ok(asks({ by: 'saved', router: r }, 'unsure'))
  assert.ok(!asks({ by: 'saved', router: r, again: true, sure: true }, 'bad_credentials'), 'refused, so the form is next')
  assert.ok(!asks({ by: 'form', body: {} }), 'the typed password is on its way')
  assert.ok(!asks({ by: 'saved', router: r, again: true }), 'the saved one once more')
})

test('a router that waits for the owner’s word is not "Signed in" on any list', async () => {
  const { push } = await load('lib/api.ts'), { RouterList } = await load('components/routers.tsx'), { Connect } = await load('pages/connect.tsx')
  const router = { id: 'r', host: '192.168.1.1', family: 'huawei-ont', model: 'DN8245V-56', name: null, here: true, saved: true, refused: false, last_used: Date.now() }
  const state = { active: 'r', gateway: '192.168.1.1', auto: null, routers: [router] }
  const lists = () => [draw(h(RouterList, { lost: true, state })), draw(h(Connect, { state }))]
  for (const html of lists()) assert.match(html, /Signed in</)
  push('snapshot', { error: { code: 'unsure', message: '' }, devices: [] })
  try {
    const [settings, connect] = lists()
    for (const html of [settings!, connect!]) assert.doesNotMatch(html, /Signed in<|You are here|is on DN8245V/)
    assert.match(settings!, /Sign in</)
  } finally { push('snapshot', null) }
})

test('a page that failed asks again when contact is back or the owner is asked, never after a refused password', async () => {
  const { push } = await load('lib/api.ts'), { QueryObserver } = await import('@tanstack/react-query')
  let tries = 0
  const stop = new QueryObserver(queryClient, { queryKey: ['call:wifi'], queryFn: async () => { tries++; throw new Error('down') } }).subscribe(() => {})
  const after = async (code?: string) => { push('snapshot', { error: code && { code, message: '' }, devices: [] }); await new Promise((r) => setTimeout(r, 20)); return tries }
  try {
    assert.equal(await after('unreachable'), 1)
    assert.equal(await after('bad_credentials'), 1)
    assert.equal(await after('unsure'), 2)
    assert.equal(await after('unsure'), 2, 'every later reading says the same')
    assert.equal(await after(), 3)
    assert.equal(await after(), 3)
  } finally { stop(); queryClient.clear(); push('snapshot', null) }
})

test('a router watched without a password always has a way to type it', async () => {
  const { Connect } = await load('pages/connect.tsx')
  const { NeedsPassword } = await load('components/routers.tsx')
  const router = (id: string, family: string, more = {}) => ({ id, host: '192.168.1.1', family, model: 'DN8245V-56', name: null, username: null, here: true, saved: true, refused: false, last_used: Date.now(), ...more })
  const at = (hash: string, active: string | null, ...routers: object[]) => { location.hash = hash; return draw(h(Connect, { state: { active, gateway: '192.168.1.1', auto: null, settings: {}, routers } })) }
  const watched = router('any@192.168.1.1#aa:1', 'any')
  // Still watching, signed out, or opened from the list of routers.
  for (const [hash, active] of [['#/connect', watched.id], ['#/home', null], [`#/connect/${watched.id}`, watched.id]] as const) assert.match(at(hash, active, watched), /id="pw"/, hash)
  // Known with its password as well: the field and the saved password next to it. In use without it, the page is not over yet.
  const real = router('huawei-ont@192.168.1.1', 'huawei-ont', { name: 'Home' })
  assert.match(at('#/connect', real.id, { ...real, watching: true }), /Sign in to .*Home.*id="pw".*Use the saved password/)
  assert.doesNotMatch(at('#/connect', real.id, real), /id="pw"/)
  // The address of a router that was forgotten since opens the list, not an empty form.
  assert.doesNotMatch(at('#/connect/gone', null, router('huawei-ont@192.168.1.1', 'huawei-ont')), /id="pw"/)
  location.hash = ''
  const notice = (what: string, more = {}) => { queryClient.setQueryData(['/state'], { active: watched.id, routers: [{ ...watched, ...more }] }); return draw(h(NeedsPassword, { what })) }
  assert.match(notice('wifi'), /Enter the password/)
  // Bawaba has the password already, so one tap is enough. One the router refused has to be typed again.
  assert.match(notice('wifi', { ...real, id: watched.id, watching: true }), />Sign in</)
  assert.match(notice('wifi', { ...real, id: watched.id, watching: true, refused: true }), /Enter the password/)
  assert.equal(notice('wifi', { ...real, id: watched.id }), '')
  // No password can open a model Bawaba does not know, so none is asked for.
  assert.equal(notice('wifi', { unsupported: true }), '')
  assert.match(notice('rt', { unsupported: true }), /cannot sign in to this model yet/)
})

test('the app shows every screen with made-up data to someone without a router, and the website keeps its own demo', async () => {
  const inside = await serve({ 'import.meta.env.VITE_APP': '"1"' })
  after(() => inside.close())
  const state = { active: null, gateway: '192.168.1.1', auto: null, settings: {}, routers: [] }
  const screens = async (server: typeof vite) => {
    const load = (file: string) => server.ssrLoadModule(`/src/${file}`)
    const [{ I18nProvider }, { queryClient }, { Connect, Reach }] = await Promise.all([load('lib/i18n.tsx'), load('lib/api.ts'), load('pages/connect.tsx')])
    return [h(Connect, { state }), h(Reach, { phone: { wifi: false } })].map((s) => renderToStaticMarkup(h(I18nProvider, null, h(QueryClientProvider, { client: queryClient, children: s }))))
  }
  for (const html of await screens(inside)) assert.match(html, /<a [^>]*href="\?demo#\/home"[^>]*>Look around with made-up data</)
  for (const html of await screens(vite)) assert.doesNotMatch(html, /made-up data/)
})

test('opening a panel does not restyle the whole page behind it', () => {
  const src = join(import.meta.dirname, '../web/src'), ui = join(src, 'components/ui'), css = readFileSync(join(src, 'index.css'), 'utf8')
  const rule = css.match(/body:has\(([^)]*)\) #root \{ pointer-events: auto; \}/)?.[1] ?? ''
  const backdrops = readdirSync(ui).flatMap((f) => [...readFileSync(join(ui, f), 'utf8').matchAll(/data-slot="([\w-]+-overlay)"/g)].map((m) => `[data-slot=${m[1]}]`))
  assert.ok(backdrops.length)
  // Only while a backdrop takes the taps. An open menu has none, and a tap beside it must not press what is under it.
  assert.deepEqual(rule.split(', ').sort(), backdrops.sort())
  assert.match(css, /@property --removed-body-scroll-bar-size \{[^}]*inherits: false/)
})

test('a list that did not load says so, and never that there is nothing in it', async () => {
  const [{ Assistant }, { Wifi }, { errorText }] = await Promise.all([load('pages/assistant.tsx'), load('pages/wifi.tsx'), load('components/bits.tsx')])
  const state = { settings: { autopilot: { on: false, quietStart: 3, quietEnd: 6 }, dnsFilters: [] }, routers: [], active: 'r' }
  queryClient.setQueryData(['/state'], state)
  await queryClient.prefetchQuery({ queryKey: ['/assistant'], retry: false, queryFn: () => Promise.reject(Object.assign(new Error('x'), { code: 'unreachable' })) })
  // Drawn the way a mounted page shows it: after its try, and not about to try again.
  const usual = queryClient.getDefaultOptions()
  queryClient.setDefaultOptions({ queries: { ...usual.queries, retryOnMount: false } })
  const html = draw(h(Assistant, { state, snapshot: null }))
  queryClient.setDefaultOptions(usual)
  assert.match(html, /role="alert"/)
  assert.doesNotMatch(html, /has not checked this network yet|No changes yet/)
  assert.match(draw(h(Wifi, { state, snapshot: null })), /role="status"/, 'the Wi-Fi page waits for its first reading')
  const ar = { lang: 'ar', has: () => false, t: (k: string) => k }
  assert.match(errorText({ code: 'invalid', message: 'Pick at least one day.' }, ar), /اختار يوم/)
  assert.equal(errorText({ code: 'invalid', message: 'Pick at least one day.' }, { ...ar, lang: 'en' }), 'Pick at least one day.')
})
