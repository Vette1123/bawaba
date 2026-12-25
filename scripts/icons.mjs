// Draws every icon and iPhone/iPad launch screen from the one mark, with macOS's own sips. Run: node scripts/icons.mjs
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const out = new URL('../web/public/', import.meta.url).pathname
const tmp = mkdtempSync(join(tmpdir(), 'bawaba-icons-'))
const MARK = '<path d="M3 29V13h4V8h5V3h8v5h5v5h4v16"/><path d="M11 29V15M16 29V9M21 29V15"/><path d="M1 29h30"/>'
/** `share` is how much of the shorter side the mark takes. */
const svg = (w, h, share, { bg = '#0f2a22', ink = '#e0bb6e', round = 0 } = {}) => {
  const k = (Math.min(w, h) * share) / 32
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${bg ? `<rect width="${w}" height="${h}" rx="${round * Math.min(w, h)}" fill="${bg}"/>` : ''}<g transform="translate(${(w - 32 * k) / 2} ${(h - 32 * k) / 2}) scale(${k})" fill="none" stroke="${ink}" stroke-width="2.1">${MARK}</g></svg>`
}
const png = async (name, source) => {
  const from = join(tmp, `${name.replace('/', '-')}.svg`)
  writeFileSync(from, source)
  await run('/usr/bin/sips', ['-s', 'format', 'png', from, '--out', join(out, `${name}.png`)])
}

/** iOS shows a launch image only when width, height and pixel ratio all match, so this is a list of real devices. CSS pixels. */
const DEVICES = [
  [440, 956, 3], [430, 932, 3], [428, 926, 3], [420, 912, 3], [414, 896, 3], [414, 896, 2], [414, 736, 3], [402, 874, 3], [393, 852, 3], [390, 844, 3], [375, 812, 3], [375, 667, 2], [320, 568, 2],
  [1032, 1376, 2], [1024, 1366, 2], [834, 1210, 2], [834, 1194, 2], [834, 1112, 2], [820, 1180, 2], [810, 1080, 2], [768, 1024, 2], [744, 1133, 2],
]
await Promise.all([
  png('icon-192', svg(192, 192, 0.6, { round: 0.19 })), png('icon-512', svg(512, 512, 0.6, { round: 0.19 })),
  // Android crops maskable icons to a circle or a squircle, so the mark stays in the middle 80% and the ground is square.
  png('icon-maskable-512', svg(512, 512, 0.46)), png('apple-touch-icon', svg(180, 180, 0.58)),
  // Android tints this one: only its shape counts.
  png('badge', svg(96, 96, 0.86, { bg: '', ink: '#fff' })),
  ...DEVICES.map(([w, h, r]) => png(`splash/${w * r}x${h * r}`, svg(w * r, h * r, 0.26))),
])
const links = DEVICES.map(([w, h, r]) => `<link rel="apple-touch-startup-image" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: portrait)" href="%BASE_URL%splash/${w * r}x${h * r}.png" />`).join('\n    ')
const page = new URL('../web/index.html', import.meta.url)
writeFileSync(page, readFileSync(page, 'utf8').replace(/<!-- splash -->[\s\S]*?(?=\n {4}<meta property="og:type")/, `<!-- splash -->\n    ${links}`))
console.log(`${DEVICES.length + 5} images`)
