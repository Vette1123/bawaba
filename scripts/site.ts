/*
 * Builds bawaba.mohamedgado.com into _site/: the website at / (English) and /ar/, and the app with made-up
 * data at /demo/, in one go:
 *
 *   pnpm build:site
 *
 * Words come from the two READMEs and colors from web/src/index.css, so neither is written twice.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { Marked } from 'marked'

export const SITE = 'https://bawaba.mohamedgado.com'
const REPO = 'https://github.com/Vette1123/bawaba'
/** The same file the app offers when it is out of date (APK in web/src/lib/api.ts). */
const APK = `${REPO}/releases/latest/download/bawaba.apk`
/** The version that file holds, by the tag of its release. main is ahead of it from the moment the version is raised until the release is out. */
export const offered = (tag: string | undefined, here: string) => tag?.replace(/^v/, '') || here
/** PLAY in web/src/lib/api.ts, which says why it is an email for now. */
const PLAY = 'mailto:hello@mohamedgado.com?subject=Bawaba%20on%20Google%20Play&body=The%20Google%20account%20on%20my%20phone%3A%20'
/** docs/film.mp4, from ffprobe. Change it when the film changes. */
const FILM_LENGTH = 'PT43S'
const OUT = '_site'

const SITE_FACTS = { '@type': 'WebSite', '@id': `${SITE}/#site`, name: 'Bawaba', alternateName: ['بوابة', 'Bawaba router control'], url: `${SITE}/`, inLanguage: ['en', 'ar'] }
const APP_FACTS = {
  '@type': 'SoftwareApplication', '@id': `${SITE}/#app`, name: 'Bawaba', alternateName: 'بوابة',
  applicationCategory: 'UtilitiesApplication', operatingSystem: 'Android 8 or later, macOS', url: `${SITE}/`, downloadUrl: APK, image: `${SITE}/social.png`,
  inLanguage: ['en', 'ar'], isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  author: { '@type': 'Person', name: 'Mohamed Gado', url: 'https://www.mohamedgado.com' },
  sameAs: [REPO],
}

export type Lang = 'en' | 'ar'
export const PAGES = {
  en: {
    file: 'README.md', policy: 'docs/privacy.md', policyName: 'Privacy policy', path: '/', dir: 'ltr', demo: '/demo/?lang=en', install: '#on-an-android-phone', other: 'ar', otherName: 'العربية',
    title: 'Control your WE router from your phone | Bawaba',
    description: 'Free Android app for home routers in Egypt (WE, Vodafone, Orange, e&): see who is on your Wi-Fi, block or slow a device, and find the fastest DNS on your line.',
    film: 'Bawaba in 43 seconds: the last 24 hours of a line, a DNS race, blocking devices, the assistant and the phone app',
    skip: 'Skip to the text', contents: 'On this page', get: 'Download for Android', play: 'Google Play: join the test', tryDemo: 'Try the demo', needs: 'Free, for Android 8 or newer.', how: 'How to install', also: 'Also on', mac: ['#on-a-mac', 'Mac'], iphone: ['#on-an-iphone-through-your-mac', 'iPhone through a Mac'], and: 'and', table: 'Supported routers', yes: /^Yes( \(\d\))?$/, share: 'social.png',
  },
  ar: {
    file: 'README.ar.md', policy: 'docs/privacy.ar.md', policyName: 'سياسة الخصوصية', path: '/ar/', dir: 'rtl', demo: '/demo/?lang=ar', install: '#على-موبايل-أندرويد', other: 'en', otherName: 'English',
    title: 'التحكم في راوتر وي WE من الموبايل وحظر الأجهزة | بوابة',
    description: 'تطبيق أندرويد مجاني للتحكم في راوتر البيت (وي وفودافون وأورنج وe&): اعرف مين على الواي فاي، احظر أي جهاز أو حدد سرعته، ولاقي أسرع DNS على خطك.',
    film: 'بوابة في 43 ثانية: آخر 24 ساعة على الخط، وسباق الـ DNS، وفصل الأجهزة، والمساعد، وتطبيق الموبايل',
    skip: 'روح للكلام على طول', contents: 'في الصفحة دي', get: 'نزّل نسخة أندرويد', play: 'جوجل بلاي: انضم للتجربة', tryDemo: 'جرّبها الأول', needs: 'مجانًا، لأندرويد 8 أو أحدث.', how: 'طريقة التثبيت', also: 'وموجودة كمان على', mac: ['#على-الماك', 'الماك'], iphone: ['#على-الآيفون-من-خلال-الماك', 'الآيفون من خلال الماك'], and: 'و', table: 'الراوترات المدعومة', yes: /^نعم( \(\d\))?$/, share: 'social-ar.png',
  },
} as const

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const plain = (html: string) => html.replace(/<[^>]+>/g, '')
/** The anchor GitHub gives a heading, so the READMEs' own #links work here too. */
const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').trim().replaceAll(' ', '-')

/** Width and height from a WebP file's header, so pictures hold their place while they load. */
export function webpSize(file: Buffer): [number, number] {
  const kind = file.toString('latin1', 12, 16)
  if (kind === 'VP8X') return [file.readUIntLE(24, 3) + 1, file.readUIntLE(27, 3) + 1]
  if (kind === 'VP8 ') return [file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff]
  if (kind === 'VP8L') { const bits = file.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1] }
  throw new Error(`Not a WebP file: ${kind}`)
}

/** Splits a README into its title, its first paragraph and the rest. Left out: GitHub's own link row and film picture (the page has buttons and a player), and the part for developers. */
export function parts(markdown: string) {
  const text = markdown.replaceAll('\r\n', '\n').replace(/^<\/?div[^>]*>$/gm, '').replace(/^## Development\n[\s\S]*?(?=^## )/m, '')
  const take = (name: string, pattern: RegExp, from: string): [string, string] => {
    const found = from.match(pattern)
    if (!found) throw new Error(`README has no ${name}: scripts/site.ts expects ${pattern}`)
    return [found[1] ?? found[0], from.replace(found[0], '')]
  }
  const [title, a] = take('title', /^# (.+)$/m, text)
  const [, b] = take('link row', /^\[[^\]]+\]\(https:\/\/bawaba[^\n]+$/m, a)
  const [, c] = take('film link', /^\[!\[[^\n]+film\.mp4\)$/m, b)
  const [lead, body] = take('first paragraph', /^([^\s#![|-][^\n]+)$/m, c)
  return { title, lead, body }
}

/** Width and height of a picture in docs/, or null when there is no such picture. */
type Size = (picture: string) => [number, number] | null

export function toHtml(markdown: string, lang: Lang, size: Size) {
  const headings: { id: string; text: string }[] = []
  let first = true
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens), id = slug(plain(html))
        if (depth === 2) headings.push({ id, text: plain(html) })
        return `<h${depth} id="${escape(id)}">${html}</h${depth}>\n`
      },
      image({ href, text }) {
        const name = href.replace(/^docs\//, ''), full = size(name)
        if (!full) throw new Error(`docs/${name} is missing`)
        const [w, h] = full
        const load = first ? '' : ' loading="lazy"'
        first = false
        const img = `<img src="/${name}" width="${w}" height="${h}" alt="${escape(text)}" decoding="async"${load}>`
        // A computer's screen can't be read at the width of a phone, so a phone gets the same page as a phone shows it.
        const small = size(`phone-${name}`)
        return small ? `<picture><source media="(max-width:40rem)" srcset="/phone-${name}" width="${small[0]}" height="${small[1]}">${img}</picture>` : `<span class="wide">${img}</span>`
      },
      link({ href, tokens }) {
        const to = /^(https?:|mailto:|#)/.test(href) ? href : `${REPO}/blob/main/${href}`
        return `<a href="${escape(to)}">${this.parser.parseInline(tokens)}</a>`
      },
      table(token) {
        const cell = (c: typeof token.header[number]) => this.parser.parseInline(c.tokens), columns = token.header.map(cell)
        // A phone has no room for the columns: there each router lists what works on it, so a "yes" shows its column's name instead.
        const row = (cells: typeof token.header) => `<tr>${cells.map(cell).map((inner, i) => {
          if (i === 0) return `<th scope="row">${inner}</th>`
          const yes = inner.match(PAGES[lang].yes)
          return yes ? `<td data-can="${escape(columns[i]! + (yes[1] ?? ''))}"><span>${inner}</span></td>` : `<td${inner && i < cells.length - 1 ? ` data-can="${escape(columns[i]!)}: "` : ''}>${inner}</td>`
        }).join('')}</tr>`
        return `<div class="scroll" role="region" tabindex="0" aria-label="${PAGES[lang].table}"><table><thead><tr>${columns.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${token.rows.map(row).join('')}</tbody></table></div>\n`
      },
      code({ text }) { return `<pre dir="ltr" tabindex="0"><code>${escape(text)}</code></pre>\n` },
    },
  })
  return { html: marked.parse(markdown) as string, headings }
}

/** The `:root` and `.dark` colors of the app, so these pages can never drift from it. */
export function tokens(css: string) {
  const block = (selector: string) => {
    const found = css.match(new RegExp(`^${selector.replace('.', '\\.')} \\{\\n([\\s\\S]*?)^\\}`, 'm'))
    if (!found) throw new Error(`web/src/index.css has no ${selector} block`)
    return found[1]
  }
  return `:root{${block(':root')}}@media (prefers-color-scheme:dark){:root{${block('.dark')}}}`
}

const CSS = `
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:1.5rem;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--background);color:var(--foreground);font:380 1.0625rem/1.7 'Alexandria Variable',system-ui,sans-serif;font-variant-numeric:tabular-nums}
:lang(ar) body,body:lang(ar){line-height:1.95}
::selection{background:var(--brass-soft)}
a{color:var(--primary);text-decoration-color:var(--brass);text-decoration-thickness:1px;text-underline-offset:.25em;unicode-bidi:isolate;overflow-wrap:anywhere}
a:focus-visible,[tabindex]:focus-visible,video:focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:.25rem}
.wrap{max-width:72rem;margin-inline:auto;padding-inline:max(1.25rem,env(safe-area-inset-left))}
.door{background:var(--door);color:var(--door-foreground)}
.door a{color:inherit}
.door a:focus-visible{outline-color:var(--door-brass)}
.bar{display:flex;align-items:center;justify-content:space-between;gap:1rem;min-height:4rem}
.bar a{display:inline-flex;align-items:center;gap:.625rem;min-height:2.75rem;text-decoration:none;font-weight:480}
.links{display:flex;gap:1.5rem}
.bar svg{width:1.75rem;height:1.75rem;flex-shrink:0}
.skip{position:absolute;inset-inline-start:1rem;top:-4rem;padding:.5rem 1rem;background:var(--door-brass)}
.door .skip{color:var(--door)}
.skip:focus{top:.75rem}
.hero{padding-block:clamp(2rem,6vw,4.5rem) clamp(2.5rem,7vw,5rem)}
h1,h2,h3{font-weight:540;text-wrap:balance;letter-spacing:-.015em;line-height:1.25}
:lang(ar) :is(h1,h2,h3){letter-spacing:0;line-height:1.55}
h1{margin:0;max-width:22ch;font-size:clamp(1.875rem,1.35rem + 2.4vw,3.25rem)}
.lead{max-width:62ch;margin:1.25rem 0 0;color:var(--door-muted);font-size:1.125rem}
.go{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:2rem}
.go a{display:inline-flex;align-items:center;min-height:3rem;padding:.5rem 1.375rem;border:1px solid var(--door-line);border-radius:var(--radius);font-weight:520;text-decoration:none;transition:transform 160ms var(--ease-out),background-color 160ms ease}
.go a:active{transform:scale(.97)}
@media (max-width:40rem){.go a{flex:1 1 100%;justify-content:center}}
.door .go a:first-child{background:var(--door-brass);border-color:var(--door-brass);color:oklch(.23 .035 80)}
.needs{margin:1rem 0 0;color:var(--door-muted);font-size:.9375rem;line-height:2}
.needs a{padding-block:.75rem}
.inlay{height:4px;border-block:1px solid color-mix(in oklch,var(--brass),transparent 45%)}
.page{display:grid;gap:0 4rem;padding-block:clamp(2rem,5vw,3.5rem) 5rem}
.page>*{min-width:0}
.toc{display:none}
main>*{max-width:68ch}
main>:is(video,.scroll,p:has(>:is(picture,.wide):only-child)){max-width:none}
video{display:block;width:100%;margin:0 0 1.5rem;height:auto;aspect-ratio:16/9;object-fit:cover;background:var(--door);border-radius:var(--radius)}
img{display:block;max-width:100%;height:auto;border-radius:var(--radius)}
h2{margin:3.5rem 0 1rem;font-size:clamp(1.375rem,1.2rem + .8vw,1.75rem)}
h3{margin:2.25rem 0 .5rem;font-size:1.125rem}
p,ul,ol,pre{margin:0 0 1.25rem}
ul,ol{padding-inline-start:1.375rem}
li{margin-block:.375rem;padding-inline-start:.25rem}
li::marker{color:var(--brass)}
code{font:.9em/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;direction:ltr;unicode-bidi:isolate;overflow-wrap:anywhere}
:not(pre)>code{padding:.1em .35em;background:var(--secondary);border-radius:.25rem}
pre{overflow-x:auto;padding:1rem 1.25rem;background:var(--door);color:var(--door-foreground);border-radius:var(--radius);text-align:left}
pre code{overflow-wrap:normal}
.scroll{overflow-x:auto;margin:0 0 1.5rem}
table{width:100%;min-width:46rem;border-collapse:collapse;font-size:.9375rem;line-height:1.55}
th,td{padding:.75rem;text-align:start;vertical-align:top;border-bottom:1px solid var(--border)}
thead th{color:var(--muted-foreground);font-weight:480;vertical-align:bottom;border-bottom-color:var(--brass)}
tbody th{font-weight:480;width:34%}
:is(th,td):first-child{padding-inline-start:0}
@media (max-width:40rem){
.scroll{overflow:visible}
table{min-width:0}
table,tbody,tr,tbody th,td{display:block}
thead{display:none}
tbody tr{display:flex;flex-wrap:wrap;gap:.375rem;padding-block:1rem;border-bottom:1px solid var(--border)}
tbody th{width:100%;padding:0 0 .25rem;border:0}
td{padding:.0625rem .5rem;border:0;border-radius:.25rem;background:var(--secondary);font-size:.875rem}
td:first-of-type{padding-inline-start:.5rem}
td:empty,td>span{display:none}
td[data-can]::before{content:attr(data-can)}
.wide{display:block;overflow-x:auto;margin-inline:-1.25rem;padding-inline:1.25rem}
.wide img{width:52rem;max-width:none}
}
@media (hover:hover) and (pointer:fine){a:hover{text-decoration-thickness:2px}.door .go a+a:hover{background:var(--door-active)}.toc a:hover{color:var(--foreground)}}
@media (min-width:64rem){
.page{grid-template-columns:minmax(0,1fr) 15rem}
.toc{display:block;grid-column:2;grid-row:1;position:sticky;top:2rem;align-self:start;font-size:.9375rem;line-height:1.5}
.toc p{margin:0 0 .75rem;font-weight:520}
.toc ul{margin:0;padding:0;list-style:none}
.toc li{margin:0;padding:0}
.toc a{display:block;padding-block:.375rem;color:var(--muted-foreground);text-decoration:none}
main{grid-column:1;grid-row:1}
}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.go a{transition:none}}
@media print{.go,.toc,video{display:none}}
`

const json = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`

type Build = { style: string; mark: string; fonts: Record<'arabic' | 'latin', string>; filmDate: string; size: Size }

const shell = (lang: Lang, head: string, body: string, b: Build) => `<!doctype html>
<html lang="${lang}" dir="${PAGES[lang].dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${head}
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="theme-color" content="#0f2a22">
<link rel="preload" as="font" type="font/woff2" crossorigin href="${b.fonts[lang === 'ar' ? 'arabic' : 'latin']}">
<style>${b.style}</style>
</head>
<body>
${body}
</body>
</html>
`

/** Every page has a twin in the other language, at the same place under /ar/. */
const twins = (sub: string) => `<link rel="alternate" hreflang="en" href="${SITE}/${sub}">
<link rel="alternate" hreflang="ar" href="${SITE}/ar/${sub}">
<link rel="alternate" hreflang="x-default" href="${SITE}/${sub}">`

const bar = (lang: Lang, sub: string, b: Build) => {
  const p = PAGES[lang]
  return `<div class="bar"><a href="${p.path}">${b.mark}<span>${lang === 'ar' ? 'بوابة' : 'Bawaba'}</span></a><span class="links"><a href="${REPO}">GitHub</a><a href="${PAGES[p.other].path}${sub}" lang="${p.other}" hreflang="${p.other}">${p.otherName}</a></span></div>`
}

/** The title, text and picture a shared link shows. */
const share = (lang: Lang, title: string, description: string, url: string) => `<meta property="og:type" content="website">
<meta property="og:site_name" content="Bawaba">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/${PAGES[lang].share}">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="640">
<meta property="og:locale" content="${lang === 'ar' ? 'ar_EG' : 'en_GB'}">
<meta name="twitter:card" content="summary_large_image">`

export function page(lang: Lang, readme: string, b: Build) {
  const p = PAGES[lang], url = SITE + p.path
  const { title, lead, body } = parts(readme)
  const { html, headings } = toHtml(body, lang, b.size)
  const inline = (md: string) => toHtml(md, lang, b.size).html.trim().replace(/^<p>|<\/p>$/g, '')
  const head = `<title>${escape(p.title)}</title>
<meta name="description" content="${escape(p.description)}">
<link rel="canonical" href="${url}">
${twins('')}
<meta name="robots" content="max-image-preview:large">
${share(lang, p.title, p.description, url)}
${json({ '@context': 'https://schema.org', '@graph': [
    SITE_FACTS,
    { ...APP_FACTS, description: p.description },
    { '@type': 'VideoObject', name: p.film, description: p.description, thumbnailUrl: `${SITE}/${p.share}`, uploadDate: b.filmDate, duration: FILM_LENGTH, contentUrl: `${SITE}/film.mp4`, inLanguage: lang },
  ] })}`
  return shell(lang, head, `<header class="door">
<a class="skip" href="#text">${p.skip}</a>
<div class="wrap">
${bar(lang, '', b)}
<div class="hero"><h1>${inline(title)}</h1>
<p class="lead">${inline(lead)}</p>
<div class="go"><a href="${APK}" data-steps="${p.install}">${p.get}</a><a href="${escape(PLAY)}">${p.play}</a><a href="${p.demo}">${p.tryDemo}</a></div>
<p class="needs">${p.needs} <a href="${p.install}">${p.how}</a>. ${p.also} <a href="${p.mac[0]}">${p.mac[1]}</a> ${p.and}${lang === 'ar' ? '' : ' '}<a href="${p.iphone[0]}">${p.iphone[1]}</a>.</p></div>
</div>
</header>
<div class="inlay"></div>
<script>document.querySelector('[data-steps]').addEventListener('click',(e)=>{const to=e.currentTarget.dataset.steps;setTimeout(()=>{location.hash=to},400)})</script>
<div class="wrap page">
<nav class="toc" aria-label="${p.contents}"><p>${p.contents}</p><ul>${headings.map((h) => `<li><a href="#${escape(h.id)}">${h.text}</a></li>`).join('')}</ul></nav>
<main id="text">
<video controls playsinline preload="none" width="1920" height="1080" poster="/${p.share}" src="/film.mp4" aria-label="${escape(p.film)}"></video>
${html}<p class="end"><a href="${p.path}privacy/">${p.policyName}</a></p></main>
</div>`, b)
}

/** The privacy policy, which Google Play links to and the app opens from its settings. */
export function policy(lang: Lang, markdown: string, b: Build) {
  const p = PAGES[lang], [, title, lead, body] = markdown.replaceAll('\r\n', '\n').match(/^# (.+)\n\n(.+)\n([\s\S]+)$/)!
  const { html } = toHtml(body!, lang, b.size)
  const name = `${title} | ${lang === 'ar' ? 'بوابة' : 'Bawaba'}`, url = `${SITE}${p.path}privacy/`
  const head = `<title>${escape(name)}</title>
<meta name="description" content="${escape(lead!)}">
<link rel="canonical" href="${url}">
${twins('privacy/')}
${share(lang, name, lead!, url)}
${json({ '@context': 'https://schema.org', '@graph': [SITE_FACTS, { '@type': 'WebPage', '@id': url, name, description: lead, url, inLanguage: lang, isPartOf: { '@id': SITE_FACTS['@id'] }, about: { '@id': APP_FACTS['@id'] } }, APP_FACTS] })}`
  return shell(lang, head, `<header class="door">
<a class="skip" href="#text">${p.skip}</a>
<div class="wrap">
${bar(lang, 'privacy/', b)}
<div class="hero"><h1>${escape(title!)}</h1>
<p class="lead">${escape(lead!)}</p></div>
</div>
</header>
<div class="inlay"></div>
<div class="wrap page">
<main id="text">
${html}</main>
</div>`, b)
}

const missing = (b: Build) => shell('en', '<title>Page not found | Bawaba</title>\n<meta name="robots" content="noindex">', `<header class="door"><div class="wrap">
<div class="bar"><a href="/">${b.mark}<span>Bawaba</span></a><a href="/ar/" lang="ar" hreflang="ar">العربية</a></div>
<div class="hero"><h1>There is no page here</h1>
<p class="lead">The address may be old or mistyped.</p>
<p class="lead" lang="ar" dir="rtl">مفيش صفحة هنا. العنوان ممكن يكون قديم أو مكتوب غلط.</p>
<div class="go"><a href="/">Go to Bawaba</a><a href="/ar/" lang="ar" hreflang="ar">افتح بوابة بالعربي</a><a href="/demo/">Try the demo</a></div></div>
</div></header><div class="inlay"></div>`, b)

const changed = (...files: string[]) => execFileSync('git', ['log', '-1', '--format=%cI', '--', ...files], { encoding: 'utf8' }).trim()

/** When each page last changed, by its place on the site ('' is the home page). */
export function sitemap(dates: Record<string, Record<Lang, string>>) {
  const pair = (sub: string) => twins(sub).replaceAll('<link', '<xhtml:link').replaceAll('">', '"/>').replaceAll('\n', '')
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${Object.entries(dates).flatMap(([sub, on]) => (['en', 'ar'] as const).map((l) => `  <url><loc>${SITE}${PAGES[l].path}${sub}</loc><lastmod>${on[l]}</lastmod>${pair(sub)}</url>`)).join('\n')}
</urlset>
`
}

function build() {
  const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
  const assets = readdirSync('dist/assets')
  const font = (script: string) => {
    const file = assets.find((f) => f.startsWith(`alexandria-${script}-wght`))
    if (!file) throw new Error(`dist/assets has no ${script} font. Build the demo first.`)
    return `/demo/assets/${file}`
  }
  const fonts = { arabic: font('arabic'), latin: font('latin') }
  const face = (src: string, range: string) => `@font-face{font-family:'Alexandria Variable';font-display:swap;font-weight:100 900;src:url(${src}) format('woff2');unicode-range:${range}}`
  const b: Build = {
    style: face(fonts.arabic, 'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC')
      + face(fonts.latin, 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD')
      + tokens(read('web/src/index.css')) + CSS,
    mark: read('web/public/favicon.svg').trim().replace('<svg ', '<svg aria-hidden="true" '),
    fonts,
    filmDate: changed('docs/film.mp4'),
    size: (picture) => existsSync(`docs/${picture}`) ? webpSize(readFileSync(`docs/${picture}`)) : null,
  }
  rmSync(OUT, { recursive: true, force: true })
  cpSync('docs/site', OUT, { recursive: true })
  cpSync('dist', `${OUT}/demo`, { recursive: true })
  // The demo must not install on a phone as if it were the app: it has no router behind it.
  const demo = read(`${OUT}/demo/index.html`), manifest = /^.*rel="manifest".*\n/m
  if (!demo.includes('src="/demo/') || !manifest.test(demo)) throw new Error('dist is not a demo build: run pnpm build:site')
  writeFileSync(`${OUT}/demo/index.html`, demo.replace(manifest, ''))
  copyFileSync('docs/film.mp4', `${OUT}/film.mp4`)
  for (const file of ['favicon.svg', 'apple-touch-icon.png', 'social.png']) copyFileSync(`web/public/${file}`, `${OUT}/${file}`)
  copyFileSync('docs/social-ar.png', `${OUT}/social-ar.png`)
  for (const lang of ['en', 'ar'] as const) {
    const { file, path } = PAGES[lang], html = page(lang, read(file), b)
    for (const [, picture] of html.matchAll(/(?:<img src|srcset)="\/([^"]+)"/g)) copyFileSync(`docs/${picture}`, `${OUT}/${picture}`)
    mkdirSync(OUT + path, { recursive: true })
    writeFileSync(`${OUT}${path}index.html`, html)
    console.log(`${path} ${(html.length / 1024).toFixed(0)} KB from ${file}`)
    mkdirSync(`${OUT}${path}privacy`, { recursive: true })
    writeFileSync(`${OUT}${path}privacy/index.html`, policy(lang, read(PAGES[lang].policy), b))
  }
  // The Android app reads this to know whether it is out of date.
  writeFileSync(`${OUT}/app.json`, JSON.stringify({ version: offered(process.env.RELEASE, JSON.parse(read('package.json')).version) }))
  writeFileSync(`${OUT}/404.html`, missing(b))
  writeFileSync(`${OUT}/sitemap.xml`, sitemap({ '': { en: changed(PAGES.en.file), ar: changed(PAGES.ar.file) }, 'privacy/': { en: changed(PAGES.en.policy), ar: changed(PAGES.ar.policy) } }))
  console.log(`/demo/, app.json, sitemap.xml and 404.html, all in ${OUT}/`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) build()
