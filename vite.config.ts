import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Stamps the service worker with this build, so installed apps notice a new one. */
let dist = ''
const stamp: Plugin = {
  name: 'stamp-worker', apply: 'build',
  configResolved(c) { dist = resolve(c.root, c.build.outDir) },
  closeBundle() {
    const sw = join(dist, 'sw.js')
    const build = createHash('sha256').update(readFileSync(join(dist, 'index.html'))).digest('hex').slice(0, 12)
    writeFileSync(sw, readFileSync(sw, 'utf8').replaceAll('__BUILD__', build))
  },
}

/** iPhones fetch the Home Screen icon without the page's certificate, so the icon travels inside the page. */
const icon: Plugin = {
  name: 'inline-touch-icon', apply: 'build',
  transformIndexHtml: (html) => html.replace(/(rel="apple-touch-icon" href=")[^"]+/, `$1data:image/png;base64,${readFileSync(new URL('./web/public/apple-touch-icon.png', import.meta.url), 'base64')}`),
}

export default defineConfig({
  root: 'web',
  base: process.env.BASE ?? '/',
  plugins: [react(), tailwindcss(), icon, stamp],
  resolve: { alias: { '@': new URL('./web/src', import.meta.url).pathname } },
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://localhost:4455' } },
})
