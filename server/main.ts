import { createReadStream, existsSync, statSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { api, OPEN_WHILE_LOCKED } from './api.ts'
import { appLock } from './applock.ts'
import { prune } from './db.ts'
import { RouterError } from './drivers/types.ts'
import { startNative } from './native.ts'
import { savedRouters, session, subscribe } from './session.ts'

const PORT = Number(process.env.PORT ?? 4455)
const DIST = join(import.meta.dirname, '../dist')
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, ...(process.env.BAWABA_DEV ? ['localhost:5173'] : []),
  // Opt-in: the name this Mac has on the owner's own VPN, e.g. behind `tailscale serve 4455`.
  ...(process.env.BAWABA_HOST ? [process.env.BAWABA_HOST] : [])])
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }

/**
 * This process holds the router password, so any web page the user visits is a potential attacker:
 * the Host check stops DNS rebinding, the Origin/Sec-Fetch checks stop cross-site requests.
 */
export function trusted(req: Pick<IncomingMessage, 'headers' | 'method'>, hosts: Set<string>): boolean {
  if (!hosts.has(req.headers.host ?? '')) return false
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (origin && !hosts.has(origin.replace(/^https?:\/\//, ''))) return false
  return req.method === 'GET' || req.method === 'HEAD' || req.headers['x-bawaba'] === '1'
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body ?? null))
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const c of req) {
    size += c.length
    if (size > 64_000) throw new RouterError('invalid', 'Request too large.')
    chunks.push(c)
  }
  const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new RouterError('invalid', 'Expected a JSON object.')
  return v
}

function serveFile(res: ServerResponse, urlPath: string) {
  let file = join(DIST, normalize(decodeURIComponent(urlPath)))
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  if (!existsSync(file)) return send(res, 503, { error: { code: 'unbuilt', message: 'Run `pnpm build` first.' } })
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': file.includes('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src http://localhost:${PORT + 1}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  })
  createReadStream(file).pipe(res)
}

const STATUS: Record<string, number> = { invalid: 400, bad_credentials: 401, expired: 401, locked: 423, app_locked: 423, unsupported: 404, unreachable: 502 }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (!trusted(req, HOSTS)) return send(res, 403, { error: { code: 'forbidden', message: 'Cross-site request refused.' } })
  if (!url.pathname.startsWith('/api/')) return serveFile(res, url.pathname)
  const route = `${req.method} ${url.pathname.slice(4)}`
  if (appLock.locked && !OPEN_WHILE_LOCKED.has(route)) return send(res, 423, { error: { code: 'app_locked', message: 'Bawaba is locked.' } })
  // The stream reconnects by itself, so it does not count as someone using the app.
  if (route !== 'GET /stream' && route !== 'GET /state') appLock.touch()
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    const write = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
    if (session.snapshot) write('snapshot', session.snapshot)
    const off = subscribe(write)
    const beat = setInterval(() => res.write(': hi\n\n'), 25_000)
    req.on('close', () => { off(); clearInterval(beat) })
    return
  }
  const handler = api[route]
  if (!handler) return send(res, 404, { error: { code: 'not_found', message: 'No such endpoint.' } })
  try {
    const body = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await readJson(req)
    send(res, 200, await handler(body))
  } catch (e) {
    const code = e instanceof RouterError ? e.code : e instanceof SyntaxError ? 'invalid' : 'internal'
    if (code === 'internal') console.error(`${req.method} ${url.pathname}:`, e)
    send(res, STATUS[code] ?? (code === 'internal' ? 500 : 409), {
      error: { code, message: code === 'internal' ? 'Something broke in Bawaba. The terminal has the details.' : (e as Error).message, ...(e instanceof RouterError ? { detail: e.detail } : {}) },
    })
  }
})

if (import.meta.main) {
  prune()
  setInterval(prune, 86_400_000).unref()
  server.listen(PORT, '127.0.0.1', () => console.log(`Bawaba → http://localhost:${PORT}`))
  startNative(PORT + 1, `http://localhost:${PORT}`)
  const last = savedRouters()[0]
  if (last) session.connectSaved(last.id).then(() => console.log(`Signed in to ${last.model}`), (e) => console.log(`Not signed in: ${e.message}`))
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { session.disconnect().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref() })
}
