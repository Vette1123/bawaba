import type { IncomingHttpHeaders } from 'node:http'
import { exchange } from '../os.ts'

export interface Reply { status: number; headers: IncomingHttpHeaders; text: string; raw: Buffer }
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

  async #send(path: string, o: RequestOpts): Promise<Reply> {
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

    const res = await exchange({
      host: this.host, port: this.port ?? (this.secure ? 443 : 80), secure: this.secure,
      path: path.startsWith('/') ? path : `/${path}`, method: o.method ?? (body !== undefined ? 'POST' : 'GET'), headers, body,
      timeoutMs: o.timeoutMs ?? 15_000, pin: this.pin, onPin: (fp) => { this.pin = fp; this.onPin?.(fp) },
    })
    for (const sc of res.headers['set-cookie'] ?? []) {
      const pair = sc.split(';', 1)[0]!
      const eq = pair.indexOf('=')
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1))
    }
    return { ...res, text: res.raw.toString('utf8').replace(/^\uFEFF/, '') }
  }
}
