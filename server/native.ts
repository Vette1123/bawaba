import { randomBytes, timingSafeEqual } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { pipeline } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { appLock } from './applock.ts'
import { session } from './session.ts'

/** Unguessable per run; the embedded router page needs it, so other sites cannot reach that port. */
export const nativeKey = randomBytes(24).toString('hex')
const sameKey = (a: string) => a.length === nativeKey.length && timingSafeEqual(Buffer.from(a), Buffer.from(nativeKey))

/** Passes the router's answer on. A header Node would refuse to send is dropped, and a page that stops halfway ends here too. */
export function relay(r: IncomingMessage, res: ServerResponse, appOrigin: string) {
  const h = { ...r.headers }
  for (const k of ['x-frame-options', 'content-security-policy', 'set-cookie', 'strict-transport-security']) delete h[k]
  for (const [k, v] of Object.entries(h)) try { http.validateHeaderName(k); http.validateHeaderValue(k, String(v)) } catch { delete h[k] }
  h['content-security-policy'] = `frame-ancestors 'self' ${appOrigin}`
  if (h.location) h.location = String(h.location).replace(/^https?:\/\/[^/]+/, '')
  res.writeHead(r.statusCode && r.statusCode >= 200 ? r.statusCode : 502, h)
  pipeline(r, res, () => {})
}

/**
 * The router's own pages, already signed in, on a second port so its scripts never share an origin with Bawaba.
 * Entry needs the per-run key; after that a SameSite=Strict cookie carries it.
 */
export function startNative(port: number, appOrigin: string) {
  http.createServer((req, res) => {
    const deny = (code: number, msg: string) => res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end(msg)
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? '')) return deny(403, 'Forbidden')
    const url = URL.parse(req.url ?? '/', `http://localhost:${port}`)
    if (!url) return deny(400, 'Bad address')
    const driver = session.driver
    const native = driver?.native?.()
    if (appLock.locked) return deny(423, 'Bawaba is locked.')
    if (!driver || !native || !session.router) return deny(503, 'Sign in to the router first.')
    if (url.pathname === '/__open') {
      const key = url.searchParams.get('key') ?? ''
      if (!sameKey(key)) return deny(403, 'Forbidden')
      const to = url.searchParams.get('to') ?? ''
      return res.writeHead(302, { 'Set-Cookie': `bawaba_native=${key}; HttpOnly; SameSite=Strict; Path=/`, Location: /^\/[^/\\]/.test(to) ? to : native.path }).end()
    }
    const key = req.headers.cookie?.match(/bawaba_native=([0-9a-f]+)/)?.[1] ?? ''
    const site = req.headers['sec-fetch-site']
    if (!sameKey(key) || (site === 'cross-site')) return deny(403, 'Forbidden')

    const target = (driver as unknown as { http: { host: string; secure: boolean; origin: string; pin?: string } }).http
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: target.host, cookie: native.cookie, connection: 'close', 'accept-encoding': 'identity' }
    if (headers.referer) headers.referer = String(headers.referer).replace(/^http:\/\/[^/]+/, target.origin)
    if (headers.origin) headers.origin = target.origin
    const up = (target.secure ? https : http).request({
      host: target.host, port: target.secure ? 443 : 80, path: req.url, method: req.method, headers, agent: false, insecureHTTPParser: true,
      ...(target.secure ? { rejectUnauthorized: false, minVersion: 'TLSv1' as const, ciphers: 'DEFAULT@SECLEVEL=0' } : {}),
    }, (r) => relay(r, res, appOrigin))
    up.on('error', () => (res.headersSent ? res.destroy() : deny(502, 'The router did not answer.')))
    // Same certificate pin as the API client: nothing (session cookie included) is sent until it matches.
    if (!target.secure) return void req.pipe(up)
    up.on('socket', (s) => s.once('secureConnect', () => {
      if (target.pin && (s as TLSSocket).getPeerCertificate().fingerprint256 !== target.pin) up.destroy()
      else req.pipe(up)
    }))
  }).on('error', () => console.error(`Port ${port} is taken, so the router's own page will not open inside Bawaba. Everything else works.`)).listen(port, '127.0.0.1')
}
