import http from 'node:http'
import https from 'node:https'
import type { TLSSocket } from 'node:tls'
import { RouterError } from './types.ts'

export interface Reply { status: number; headers: http.IncomingHttpHeaders; text: string; raw: Buffer }
export interface RequestOpts {
  method?: string
  form?: Record<string, string> | string
  json?: unknown
  body?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

/**
 * HTTP client for one router: cookie jar, trust-on-first-use certificate pin, one request at a time.
 * Home routers ship self-signed (often expired) certificates, so CA checks cannot work; the pin replaces them.
 */
export class RouterHttp {
  readonly host: string
  secure = true
  port: number | undefined
  cookies = new Map<string, string>()
  pin: string | undefined
  onPin: ((fp: string) => void) | undefined
  #queue: Promise<unknown> = Promise.resolve()

  constructor(host: string, opts: { secure?: boolean; port?: number; pin?: string; onPin?: (fp: string) => void } = {}) {
    this.host = host
    this.secure = opts.secure ?? true
    this.port = opts.port
    this.pin = opts.pin
    this.onPin = opts.onPin
  }

  get origin() {
    return `${this.secure ? 'https' : 'http'}://${this.host}${this.port ? `:${this.port}` : ''}`
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  /** Requests run in order: these web servers drop connections when hit in parallel. */
  request(path: string, opts: RequestOpts = {}): Promise<Reply> {
    const run = this.#queue.then(() => this.#send(path, opts))
    this.#queue = run.catch(() => {})
    return run
  }

  #send(path: string, o: RequestOpts): Promise<Reply> {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0',
      Accept: '*/*',
      Connection: 'close',
      Referer: `${this.origin}/`,
      ...o.headers,
    }
    let body = o.body
    if (o.form !== undefined) {
      body = typeof o.form === 'string' ? o.form : new URLSearchParams(o.form).toString()
      headers['Content-Type'] ??= 'application/x-www-form-urlencoded'
    } else if (o.json !== undefined) {
      body = JSON.stringify(o.json)
      headers['Content-Type'] ??= 'application/json; charset=utf-8'
    }
    if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body))
    // An empty Cookie asks for a request without the session.
    if (headers.Cookie === '') delete headers.Cookie
    else if (this.cookies.size && headers.Cookie === undefined) headers.Cookie = this.cookieHeader()

    return new Promise((resolve, reject) => {
      const lib = this.secure ? https : http
      const req = lib.request(
        {
          host: this.host,
          port: this.port ?? (this.secure ? 443 : 80),
          path: path.startsWith('/') ? path : `/${path}`,
          method: o.method ?? (body !== undefined ? 'POST' : 'GET'),
          headers,
          agent: false,
          insecureHTTPParser: true,
          ...(this.secure ? { rejectUnauthorized: false, minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' } : {}),
        },
        (res) => {
          for (const sc of res.headers['set-cookie'] ?? []) {
            const pair = sc.split(';', 1)[0]!
            const eq = pair.indexOf('=')
            if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1))
          }
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            const raw = Buffer.concat(chunks)
            resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, text: raw.toString('utf8').replace(/^\uFEFF/, '') })
          })
          res.on('error', reject)
        },
      )
      // The pin is checked before the request body (which may carry the password) leaves this machine.
      if (this.secure) {
        req.on('socket', (s) => s.once('secureConnect', () => {
          const fp = (s as TLSSocket).getPeerCertificate().fingerprint256
          if (!fp) return
          if (!this.pin) {
            this.pin = fp
            this.onPin?.(fp)
          } else if (this.pin !== fp) {
            req.destroy(new RouterError('cert_changed', 'The router certificate changed since the first connection.'))
          }
        }))
        // Hold the body back until the handshake is verified.
        req.on('socket', (s) => s.once('secureConnect', () => { if (!req.destroyed) req.end(body) }))
      } else {
        req.end(body)
      }
      req.setTimeout(o.timeoutMs ?? 15_000, () => req.destroy(new RouterError('unreachable', `The router at ${this.host} did not answer in time.`)))
      req.on('error', (e: NodeJS.ErrnoException) =>
        reject(e instanceof RouterError ? e : new RouterError('unreachable', `Can't reach the router at ${this.host}.`, { cause: e.code ?? e.message })))
    })
  }
}
