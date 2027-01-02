import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { OPEN_WHILE_LOCKED, problem } from './api.ts'
import { api, MAC_ONLY } from './mac.ts'
import { leave, timed } from './access.ts'
import { auto } from './autosign.ts'
import { appLock } from './applock.ts'
import { prune } from './db.ts'
import { RouterError } from './drivers/types.ts'
import { startNative } from './native.ts'
import { CA_FILE, COOKIE, move, newMove, pair, phoneHosts, startPhone, tailName, track, whoIs, type Caller } from './phone.ts'
import { session, subscribe } from './session.ts'

const PORT = Number(process.env.PORT ?? 4455)
const DIST = process.env.BAWABA_DIST ?? join(import.meta.dirname, '../dist')
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, ...(process.env.BAWABA_DEV ? ['localhost:5173'] : [])])
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }

/**
 * This process holds the router password, so any web page the user visits is a potential attacker:
 * the Host check stops DNS rebinding, the Origin/Sec-Fetch checks stop cross-site requests.
 */
export function trusted(req: Pick<IncomingMessage, 'headers' | 'method'> & { url?: string }, hosts: Set<string>): boolean {
  if (!hosts.has(req.headers.host ?? '')) return false
  const site = req.headers['sec-fetch-site']
  // Opening the page itself is harmless from anywhere: it holds no data and cannot be framed.
  // Safari calls it cross-site right after its certificate warning, so refusing would lock out every new iPhone.
  const opening = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' && !!req.url && !req.url.includes('/api/')
  if (opening) return true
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
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
    // A page from before an update asks for a script that is gone. The app's page is not that script, and phones would keep it as one.
    if (urlPath.includes('/assets/')) return send(res, 404, { error: { code: 'not_found', message: 'No such file.' } })
    file = join(DIST, 'index.html')
  }
  if (!existsSync(file)) return send(res, 503, { error: { code: 'unbuilt', message: 'Run `pnpm build` first.' } })
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': file.includes('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src http://localhost:${PORT + 1}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  })
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

const STATUS: Record<string, number> = { invalid: 400, bad_credentials: 401, expired: 401, locked: 423, app_locked: 423, unsupported: 404, unreachable: 502 }

/** `lan` is the port phones use. There, and behind the owner's VPN name, a request needs a paired phone's cookie. */
export const answer = (lan: boolean) => (req: IncomingMessage, res: ServerResponse) => respond(lan, req, res).catch((e: NodeJS.ErrnoException) => {
  // Nothing a request says may end the app: `//` and `/%` are not addresses, and an update replaces the files while they are read.
  const theirs = e instanceof URIError || e.code === 'ERR_INVALID_URL'
  if (!theirs) console.error(e)
  if (res.headersSent) res.destroy()
  else send(res, theirs ? 400 : 500, { error: { code: theirs ? 'invalid' : 'internal', message: 'Bawaba could not answer this request.' } })
})

async function respond(lan: boolean, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const vpn = !lan && !!tailName && req.headers.host === tailName
  const away = lan || vpn
  if (!trusted(req, lan ? phoneHosts() : vpn ? new Set([tailName!]) : HOSTS)) return send(res, 403, { error: { code: 'forbidden', message: 'Cross-site request refused.' } })
  if (url.pathname === '/bawaba-ca.crt' && existsSync(CA_FILE)) return void createReadStream(CA_FILE).pipe(res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="bawaba-ca.crt"' }))
  // iPhones read this when the page loads. Android shares its cookies with the installed app and needs no key.
  const mover = away && url.pathname === '/manifest.webmanifest' && !/android/i.test(req.headers['user-agent'] ?? '') && whoIs(req)?.phone
  if (mover) {
    const manifest = { ...JSON.parse(readFileSync(join(DIST, 'manifest.webmanifest'), 'utf8')), start_url: `./?app=${newMove(mover).key}` }
    return void res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' }).end(JSON.stringify(manifest))
  }
  if (!url.pathname.startsWith('/api/')) return serveFile(res, url.pathname)
  const route = `${req.method} ${url.pathname.slice(4)}`
  let who: Caller = {}
  if (away) {
    if (route === 'POST /pair') {
      try {
        const b = await readJson(req)
        res.setHeader('Set-Cookie', `${COOKIE}=${b.app ? move(String(b.app)) : pair(String(b.code ?? ''), String(b.name ?? ''))}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict`)
        return send(res, 200, { ok: true })
      } catch (e) { return send(res, 400, { error: { code: e instanceof RouterError ? e.code : 'invalid', message: (e as Error).message } }) }
    }
    const known = whoIs(req)
    if (!known) return send(res, 401, { error: { code: 'unpaired', message: 'This phone is not paired with Bawaba.' } })
    if (MAC_ONLY.has(route)) return send(res, 403, { error: { code: 'mac_only', message: 'Do this on the Mac.' } })
    who = known
  }
  if (!away && appLock.locked && !OPEN_WHILE_LOCKED.has(route)) return send(res, 423, { error: { code: 'app_locked', message: 'Bawaba is locked.' } })
  // The stream reconnects by itself, so it does not count as someone using the app.
  if (!away && route !== 'GET /stream' && route !== 'GET /state') appLock.touch()
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    // Locking closes what is already open too. The page asks why, and shows the lock.
    const shut = () => !away && appLock.locked && !!res.end()
    const write = (type: string, data: unknown) => { if (!shut()) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`) }
    if (session.snapshot) write('snapshot', session.snapshot)
    const off = subscribe(write)
    const beat = setInterval(() => { if (!shut()) res.write(': hi\n\n') }, 25_000)
    const untrack = who.phone ? track(who.phone, () => res.end()) : () => {}
    res.on('close', () => { off(); untrack(); clearInterval(beat) })
    return
  }
  const handler = api[route]
  if (!handler) return send(res, 404, { error: { code: 'not_found', message: 'No such endpoint.' } })
  try {
    const body = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await readJson(req)
    send(res, 200, await handler(body, who))
  } catch (e) {
    const error = problem(e, `${req.method} ${url.pathname}`)
    send(res, STATUS[error.code] ?? (error.code === 'internal' ? 500 : 409), { error })
  }
}
const server = http.createServer(answer(false))

if (import.meta.main) {
  prune()
  setInterval(prune, 86_400_000).unref()
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE') throw e
    console.error(`Port ${PORT} is taken. Bawaba may already be running: open http://localhost:${PORT}. To use another port: PORT=4500 pnpm start`)
    process.exit(1)
  })
  server.listen(PORT, '127.0.0.1', () => console.log(`Bawaba → http://localhost:${PORT}`))
  startNative(PORT + 1, `http://localhost:${PORT}`)
  try { startPhone(answer(true)) } catch (e) { console.error('phone access:', (e as Error).message) }
  // Also lifts a pause that ran out while Bawaba was closed, so a router that is not there yet is tried again.
  void auto.tick()
  setInterval(() => void auto.tick(), 15_000).unref()
  // Nobody would end a pause or a priority after this, so they end now. Blocks and bedtimes stay as they are.
  // SIGHUP is the Terminal window being closed. Nothing can be printed there any more, and that must not cut this short.
  for (const out of [process.stdout, process.stderr]) out.on('error', () => {})
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => {
    const { driver } = session
    leave(() => session.disconnect(), timed, 5_000).finally(() => process.exit(0))
    // Signing out always gets its turn: a session left open keeps everyone out of the router page, and Bawaba too.
    setTimeout(() => void driver?.logout().catch(() => {}), 7_000).unref()
    setTimeout(() => process.exit(0), 10_000).unref()
  })
}
