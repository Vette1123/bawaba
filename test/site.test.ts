import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { offered, PAGES, page, policy, sitemap, SITE, tokens, webpSize, type Lang } from '../scripts/site.ts'

// Read, not imported: api.ts only loads in a browser.
const link = (name: string) => readFileSync('web/src/lib/api.ts', 'utf8').match(new RegExp(`export const ${name} = '([^']+)'`))![1]!
const APK = link('APK'), PLAY = link('PLAY')

const build = {
  style: '', mark: '', fonts: { arabic: '/a.woff2', latin: '/l.woff2' }, filmDate: '2026-12-01T00:00:00Z',
  size: (picture: string) => existsSync(`docs/${picture}`) ? webpSize(readFileSync(`docs/${picture}`)) : null,
}
const html = (lang: Lang) => page(lang, readFileSync(PAGES[lang].file, 'utf8'), build)

for (const lang of ['en', 'ar'] as const) {
  test(`${lang}: every link inside the page has something to land on`, () => {
    const out = html(lang)
    const ids = new Set([...out.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))
    const links = [...out.matchAll(/(?:href|data-steps)="#([^"]+)"/g)].map((m) => m[1]!)
    assert.ok(links.length > 8, `only ${links.length} links found`)
    assert.deepEqual(links.filter((l) => !ids.has(l)), [])
  })

  test(`${lang}: the download is the file the app itself offers, and the page points at its other language`, () => {
    const out = html(lang)
    assert.ok(out.includes(`<a href="${APK}" data-steps=`))
    assert.ok(out.includes(`<a href="${PLAY.replaceAll('&', '&amp;')}">`), 'the Google Play button, the same as in the demo')
    assert.ok(out.includes(`<link rel="canonical" href="${SITE}${PAGES[lang].path}">`))
    for (const l of ['en', 'ar'] as const) assert.ok(out.includes(`hreflang="${l}" href="${SITE}${PAGES[l].path}"`))
    assert.ok(out.includes(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">`))
  })

  test(`${lang}: someone on a phone finds the steps, and can read the routers and the pictures`, () => {
    const out = html(lang), steps = PAGES[lang].install
    assert.equal(out.split(`"${steps}"`).length - 1, 2, 'the download button and the "how to install" link')
    const first = out.slice(out.indexOf(`id="${steps.slice(1)}"`)).match(/<li>(.*?)<\/li>/)![1]!
    assert.ok(first.includes(`href="${APK}"`), 'step 1 is the download itself')
    const cells = [...out.matchAll(/<td([^>]*)>(.*?)<\/td>/g)]
    const bare = cells.filter(([, , inner]) => PAGES[lang].yes.test(inner!.replace(/<[^>]+>/g, ''))).filter(([, attrs]) => !attrs!.includes('data-can="'))
    assert.ok(cells.length > 50)
    assert.deepEqual(bare, [], 'a "yes" with no column name beside it')
    assert.equal(out.match(/<source media="\(max-width:40rem\)"/g)?.length, 1)
    assert.ok(!out.includes('pnpm dev'), 'the part for developers stays on GitHub')
  })

  test(`${lang}: search results get a whole title and description`, () => {
    const { title, description } = PAGES[lang]
    assert.ok(title.length <= 60, `title is ${title.length} characters`)
    assert.ok(description.length >= 110 && description.length <= 165, `description is ${description.length} characters`)
    const facts = [...html(lang).matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]!))
    assert.deepEqual(facts[0]['@graph'].map((g: { '@type': string }) => g['@type']), ['WebSite', 'SoftwareApplication', 'VideoObject'])
  })
}

// Google Play and the app's settings open these two addresses.
for (const lang of ['en', 'ar'] as const) {
  test(`${lang}: the privacy policy has its own page, reachable from the home page`, () => {
    const out = policy(lang, readFileSync(PAGES[lang].policy, 'utf8'), build), path = `${PAGES[lang].path}privacy/`
    assert.ok(out.includes(`<html lang="${lang}" dir="${PAGES[lang].dir}">`))
    assert.ok(out.includes(`<link rel="canonical" href="${SITE}${path}">`))
    assert.ok(out.includes(`<a href="${PAGES[PAGES[lang].other].path}privacy/" lang="${PAGES[lang].other}"`), 'the language link stays on the policy')
    assert.ok(out.includes(`<meta property="og:image" content="${SITE}/${PAGES[lang].share}">`), 'a shared link shows a picture')
    assert.ok(out.includes(`<meta property="og:url" content="${SITE}${path}">`))
    const facts = JSON.parse(out.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? '{"@graph":[]}')
    assert.equal(facts['@graph'].find((f: { '@type': string }) => f['@type'] === 'WebPage')?.url, SITE + path)
    assert.ok(out.includes('href="mailto:'), 'someone can ask')
    assert.ok(html(lang).includes(`<a href="${path}">`))
  })
}

test('phones hear of a new version only when it can be downloaded', () => {
  assert.equal(offered('v1.0.3', '1.0.4'), '1.0.3')
  assert.equal(offered(undefined, '1.0.4'), '1.0.4')
  assert.match(readFileSync('scripts/site.ts', 'utf8'), /app\.json`, JSON\.stringify\(\{ version: offered\(process\.env\.RELEASE,/)
})

test('the sitemap names every page, each with its twin', () => {
  const xml = sitemap({ '': { en: '2026-12-01', ar: '2026-12-02' }, 'privacy/': { en: '2026-12-03', ar: '2026-12-03' } })
  assert.deepEqual([...xml.matchAll(/<loc>([^<]+)</g)].map((m) => m[1]!.replace(SITE, '')), ['/', '/ar/', '/privacy/', '/ar/privacy/'])
  assert.equal(xml.match(/<xhtml:link rel="alternate" hreflang="ar" href="[^"]+"\/>/g)?.length, 4)
})

test('the site takes its colors from the app', () => {
  const css = tokens(readFileSync('web/src/index.css', 'utf8').replaceAll('\r\n', '\n'))
  for (const name of ['--door', '--brass', '--foreground']) assert.ok(css.includes(`${name}:`), name)
})
