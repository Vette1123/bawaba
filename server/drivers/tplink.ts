import { constants, createCipheriv, createDecipheriv, createHash, createPublicKey, publicEncrypt, randomInt, type KeyObject } from 'node:crypto'
import type { Family } from './registry.ts'
import type { RouterHttp } from './http.ts'
import {
  normMac, RouterError, type Band, type Credentials, type Device, type Driver, type LineStats, type RouterInfo, type WanStatus,
} from './types.ts'

/**
 * TP-Link Archer VR web UI: an "act" list posted to /cgi_gdpr, AES-128-CBC encrypted, signed with the router's
 * 512-bit RSA key (no padding), authorised by a session cookie plus a TokenID header.
 */
const GET = 1, GL = 5, GS = 6, OP = 7, CGI = 8
interface Act { type: number; oid: string; attrs?: string[]; stack?: string }
type Item = Record<string, string>
const ZERO = '0,0,0,0,0,0'

const num = (s: string | undefined) => {
  const n = Number(s)
  return s && Number.isFinite(n) ? n : undefined
}
const tenths = (s: string | undefined) => (num(s) === undefined ? undefined : num(s)! / 10)
const b64url = (hex: string) => Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex').toString('base64url')
const digits = () => String(Date.now() * 1000 + randomInt(1000)).slice(0, 16)
const ret = (text: string) => num(text.match(/\$\.ret=(\d+)|"ret"\s*:\s*"?(\d+)/)?.slice(1).find(Boolean))

/** Response blocks `[stack]actIndex` followed by key=value lines, grouped by act. */
function blocks(text: string, count: number): Item[][] {
  const out: Item[][] = Array.from({ length: count }, () => [])
  let item: Item | undefined
  for (const line of text.split('\n').map((l) => l.replace(/\r$/, ''))) {
    if (line.startsWith('[')) {
      const i = line.match(/^\[\d+,\d+,\d+,\d+,\d+,\d+\](\d+)/)?.[1]
      item = i === undefined ? undefined : {}
      if (item) out[Number(i)]?.push(item)
    } else if (item && line.includes('=')) {
      item[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1)
    }
  }
  return out
}

export class TpLink implements Driver {
  readonly family = 'tplink'
  http: RouterHttp
  #creds: Credentials | null = null
  #session: { key: string; iv: string; hash: string; rsa: KeyObject; seq: number; token?: string } | null = null

  constructor(http: RouterHttp) {
    this.http = http
  }

  async #post(path: string, body: string, token?: string) {
    return this.http.request(`${path}?_=${Date.now()}`, {
      method: 'POST', body, headers: { 'Content-Type': 'text/plain', ...(token ? { TokenID: token } : {}) },
    })
  }

  /** Encrypt, sign, send, decrypt. The sign-in request also hands the router the AES key. */
  async #send(data: string, isLogin: boolean) {
    const s = this.#session!
    const aes = createCipheriv('aes-128-cbc', s.key, s.iv)
    const enc = Buffer.concat([aes.update(data, 'utf8'), aes.final()]).toString('base64')
    const plain = Buffer.from(`${isLogin ? `key=${s.key}&iv=${s.iv}&` : ''}h=${s.hash}&s=${s.seq + enc.length}`)
    let sign = ''
    for (let at = 0; at < plain.length; at += 64) {
      const block = Buffer.alloc(64)
      plain.copy(block, 0, at, at + 64)
      sign += publicEncrypt({ key: s.rsa, padding: constants.RSA_NO_PADDING }, block).toString('hex')
    }
    const r = await this.#post('/cgi_gdpr', `sign=${sign}\r\ndata=${enc}\r\n`, s.token)
    if (r.status !== 200) return { status: r.status, text: r.text }
    try {
      const d = createDecipheriv('aes-128-cbc', s.key, s.iv)
      return { status: 200, text: Buffer.concat([d.update(Buffer.from(r.text, 'base64')), d.final()]).toString('utf8') }
    } catch {
      return { status: 401, text: r.text } // not encrypted with our key: the session is gone
    }
  }

  #encode(acts: Act[]) {
    return `${acts.map((a) => a.type).join('&')}\r\n${acts
      .map((a, i) => `[${a.oid}#${a.stack ?? ZERO}#${ZERO}]${i},${a.attrs?.length ?? 0}\r\n${(a.attrs ?? []).join('\r\n')}\r\n`)
      .join('')}`
  }

  async login(c: Credentials) {
    this.#creds = null
    this.#session = null
    this.http.cookies.clear()
    const r = await this.#post('/cgi/getGDPRParm', '')
    const [ee, nn, seq] = ['ee', 'nn', 'seq'].map((k) => r.text.match(new RegExp(`var ${k}="([0-9a-fA-F]+)"`))?.[1])
    if (!ee || nn?.length !== 128 || !seq) throw new RouterError('unsupported', 'The router did not send its sign-in key.')
    const username = c.username || 'admin'
    this.#session = {
      key: digits(), iv: digits(), seq: Number(seq),
      hash: createHash('md5').update(username + c.password).digest('hex'),
      rsa: createPublicKey({ key: { kty: 'RSA', n: b64url(nn), e: b64url(ee) }, format: 'jwk' }),
    }
    const attrs = [`UserName=${username}`, `Passwd=${Buffer.from(c.password, 'utf8').toString('base64')}`]
    const res = await this.#send(this.#encode([{ type: CGI, oid: '/cgi/login', attrs }]), true)
    const code = ret(res.text)
    if (res.status !== 200 || code !== 0) {
      this.#session = null
      const forbid = num(res.text.match(/var currForbidTime=(\d+)/)?.[1]) ?? 0
      const tries = num(res.text.match(/var currAuthTimes=(\d+)/)?.[1]) ?? 0
      if (forbid > 0 || tries >= 5) throw new RouterError('locked', 'Too many wrong passwords. The router is locked for now.', { seconds: forbid })
      throw new RouterError('bad_credentials', 'Wrong username or password.', { code })
    }
    const token = (await this.http.request('/')).text.match(/var token="([^"]+)"/)?.[1]
    if (!token) throw new RouterError('unsupported', 'The router signed in but gave no session token.')
    this.#session.token = token
    this.#creds = c
  }

  async logout() {
    if (!this.#creds) return
    this.#creds = null
    await this.#send(this.#encode([{ type: CGI, oid: '/cgi/logout' }]), false)
    this.#session = null
    this.http.cookies.clear()
  }

  /** Signs in again once if the router dropped the session, never retrying a refused password. */
  async #acts(acts: Act[]): Promise<Item[][]> {
    if (!this.#creds) throw new RouterError('expired', 'Not signed in to the router.')
    const data = this.#encode(acts)
    let r = await this.#send(data, false)
    // This CGI stack answers 500/406 now and then.
    for (let i = 0; i < 2 && (r.status === 500 || r.status === 406); i++) r = await this.#send(data, false)
    if (r.status === 401 || r.status === 403) {
      await this.login(this.#creds)
      r = await this.#send(data, false)
      if (r.status === 401 || r.status === 403) throw new RouterError('expired', 'The router refused the request.')
    }
    const error = num(r.text.match(/\[error\](\d+)/)?.[1])
    if (r.status !== 200 || error !== 0) {
      throw new RouterError('rejected', 'The router rejected the request.', { status: r.status, code: error })
    }
    return blocks(r.text, acts.length)
  }

  async info(): Promise<RouterInfo> {
    const [dev] = await this.#acts([{ type: GET, oid: 'IGD_DEV_INFO', attrs: ['hardwareVersion', 'modelName', 'softwareVersion'] }])
    const usage = await this.#acts([
      { type: GET, oid: 'DAILY_PROC_STAT', attrs: ['CPUUsage'] },
      { type: GET, oid: 'DAILY_MEM_STAT', attrs: ['total', 'free'] },
    ]).catch(() => [])
    const total = num(usage[1]?.[0]?.total), free = num(usage[1]?.[0]?.free)
    return {
      vendor: 'TP-Link', model: dev?.[0]?.modelName || 'Archer VR', firmware: dev?.[0]?.softwareVersion, hardware: dev?.[0]?.hardwareVersion,
      cpuPct: num(usage[0]?.[0]?.CPUUsage),
      memPct: total && free !== undefined ? Math.round((1 - free / total) * 100) : undefined,
    }
  }

  async devices(): Promise<Device[]> {
    const [hosts = []] = await this.#acts([{ type: GL, oid: 'LAN_HOST_ENTRY', attrs: ['IPAddress', 'MACAddress', 'hostName', 'X_TP_ConnType', 'active'] }])
    const bands: Record<string, Band> = { '0': 'lan', '1': '2.4', '2': '2.4', '3': '5', '4': '5' }
    return hosts.filter((h) => h.MACAddress).map((h) => ({
      mac: normMac(h.MACAddress!), ip: h.IPAddress ?? '', hostname: h.hostName ?? '',
      band: bands[h.X_TP_ConnType ?? ''] ?? 'unknown', online: h.active !== '0', blocked: false,
    }))
  }

  async line(): Promise<LineStats> {
    const [slots = []] = await this.#acts([{
      type: GL, oid: 'WAN_DSL_INTF_CFG',
      attrs: ['status', 'modulationType', 'upstreamCurrRate', 'downstreamCurrRate', 'upstreamMaxRate', 'downstreamMaxRate',
        'upstreamNoiseMargin', 'downstreamNoiseMargin', 'upstreamAttenuation', 'downstreamAttenuation'],
    }])
    const l = slots.find((s) => s.status && s.status !== 'Disabled') ?? {}
    return {
      kind: 'dsl', up: l.status === 'Up', mode: l.modulationType || undefined,
      upKbps: num(l.upstreamCurrRate), downKbps: num(l.downstreamCurrRate),
      maxUpKbps: num(l.upstreamMaxRate), maxDownKbps: num(l.downstreamMaxRate),
      snrUpDb: tenths(l.upstreamNoiseMargin), snrDownDb: tenths(l.downstreamNoiseMargin),
      attenuationUpDb: tenths(l.upstreamAttenuation), attenuationDownDb: tenths(l.downstreamAttenuation),
    }
  }

  async wan(): Promise<WanStatus> {
    const [list = []] = await this.#acts([{ type: GS, oid: 'WAN_IP_CONN', attrs: ['enable', 'externalIPAddress', 'defaultGateway', 'name', 'connectionStatus', 'DNSServers'] }])
    const on = list.filter((w) => w.enable !== '0')
    const w = on.find((x) => x.connectionStatus === 'Connected') ?? on[0]
    return {
      connected: w?.connectionStatus === 'Connected', type: w?.name, ip: w?.externalIPAddress, gateway: w?.defaultGateway,
      dns: w?.DNSServers?.split(',').filter((d) => d && d !== '0.0.0.0'),
    }
  }

  async reboot() {
    await this.#acts([{ type: OP, oid: 'ACT_REBOOT' }])
      .catch((e: RouterError) => { if (e.code !== 'unreachable') throw e }) // it can hang up while restarting
    this.#creds = null
  }

  native() {
    return { cookie: this.http.cookieHeader(), path: '/' }
  }
}

export const tplink: Family = {
  id: 'tplink',
  models: ['Archer VR400'],
  async detect({ text }, probe) {
    const model = text.match(/Archer VR\d+v?/)?.[0]
    if (!model) return null
    if (text.includes('cgi/getGDPRParm')) return model
    return (await probe('/js/lib.js'))?.text.includes('cgi/getGDPRParm') ? model : null
  },
  create: (http) => new TpLink(http),
}
