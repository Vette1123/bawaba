import { arpText, knock, ownNetworks, pingText, Resolver } from '../os.ts'
import type { Family } from './registry.ts'
import { RouterHttp, type Reply } from './http.ts'
import { normMac, RouterError, type Device, type Driver, type RouterInfo, type WanStatus } from './types.ts'

/**
 * Any router at all, without signing in. This Mac asks its own network who is there, so nothing on the router can be
 * read or changed, but devices, DNS, speed, outages and Wi-Fi checks all work.
 */
const num = (ip: string) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0)
const dotted = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.')

/** Every address in this Mac's network, at most the 254 around it. */
export function neighbours(own: { address: string; netmask: string }): string[] {
  const mask = Math.max(num(own.netmask), num('255.255.255.0'))
  const from = (num(own.address) & mask) >>> 0
  return Array.from({ length: (~mask >>> 0) - 1 }, (_, i) => dotted(from + 1 + i)).filter((ip) => ip !== own.address)
}

/** `arp -anl`: address, hardware address, and how long ago each side was heard. A row nobody answers for stays, marked expired. */
export function parseArp(out: string): { ip: string; mac: string; fresh: boolean; self: boolean }[] {
  return out.split('\n').flatMap((l) => {
    const m = l.match(/^(\d+\.\d+\.\d+\.\d+)\s+((?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2})\s+(\S+)\s+(\S+)/i)
    if (!m || /^(22[4-9]|23\d|255)\.|\.255$|^169\.254\./.test(m[1]!)) return []
    const mac = normMac(m[2]!.split(':').map((x) => x.padStart(2, '0')).join(''))
    if (mac === 'FF:FF:FF:FF:FF:FF') return []
    return [{ ip: m[1]!, mac, fresh: [m[3]!, m[4]!].some((x) => /\d/.test(x)), self: m[3] === '(none)' && m[4] === '(none)' }]
  })
}

/** A page that turns us away is titled after the refusal, and a sign-in box can carry the name of the file it guards. */
const REFUSAL = /\b(authori[sz]ation|unauthori[sz]ed|authentication|forbidden|access\s+denied|not\s+found)\b|^\s*(error\s*)?40[134]\s*$/i
const FILE = /^\s*[\w./-]+\.(s?html?|asp|cgi|php)\s*$/i
const MODEL = /[a-z]-?\d{2,}/i
const namesRouter = (x?: string) => !!x && !FILE.test(x) && (MODEL.test(x) || !REFUSAL.test(x))

/** What the sign-in page calls itself. Shown to the owner, and in the "please support my router" note. */
export function guessModel(landing: Reply | null): string {
  if (!landing) return ''
  const realm = String(landing.headers['www-authenticate'] ?? '').match(/realm="?([^"]+)/)?.[1]
  const title = landing.text.match(/<title[^>]*>([^<]{2,80})<\/title>/i)?.[1]?.replace(/&[a-z#\d]+;/gi, ' ')
  const page = [title, realm].filter(namesRouter).join(' ').replace(/[^\p{L}\p{N} .()/+-]/gu, ' ').replace(/\s+/g, ' ').trim()
  return /^(login|index|home|router|web|admin|untitled|please wait|loading)?\W*$/i.test(page) ? '' : page.slice(0, 40)
}

export class AnyRouter implements Driver {
  readonly family = 'any'
  http: RouterHttp
  #names = new Map<string, { at: number; name: string }>()
  #swept = 0

  constructor(http: RouterHttp) {
    this.http = http
  }

  async login() {}
  async logout() {}

  async info(): Promise<RouterInfo> {
    const ask = async (http: RouterHttp) => guessModel(await http.request('/', { timeoutMs: 6000 }).catch(() => null))
    return { vendor: '', model: (await ask(this.http)) || (await ask(new RouterHttp(this.http.host, { secure: !this.http.secure }))) }
  }

  #own() {
    const at = num(this.http.host)
    return ownNetworks().find((i) => ((num(i.address) & num(i.netmask)) >>> 0) === ((at & num(i.netmask)) >>> 0))
  }

  async devices(): Promise<Device[]> {
    const own = this.#own()
    if (!own) throw new RouterError('unreachable', 'Not on the router\'s network.')
    const table = async () => parseArp(await arpText())
    const all = neighbours(own), inside = new Set([...all, own.address])
    const full = performance.now() - this.#swept > 60_000 || !this.#swept
    if (full) this.#swept = performance.now()
    await knock(full ? all : (await table()).filter((r) => inside.has(r.ip) && !r.self).map((r) => r.ip))
    await new Promise((r) => setTimeout(r, full ? 1500 : 500))
    const rows = (await table()).filter((r) => inside.has(r.ip) && r.ip !== this.http.host)
    if (!rows.length) throw new RouterError('unreachable', 'Nobody answers on this network.')
    void this.#learn(rows.filter((r) => r.fresh && !r.self))
    return rows.map((r) => ({
      mac: r.mac, ip: r.ip, hostname: this.#names.get(r.mac)?.name ?? '', band: 'unknown', online: r.fresh || r.self, blocked: false,
    }))
  }

  /** Asks each new device, then the router, what it is called. The answers show from the next reading on. */
  async #learn(rows: { ip: string; mac: string }[]) {
    const now = Date.now()
    await Promise.all(rows.filter((r) => now - (this.#names.get(r.mac)?.at ?? 0) > 600_000).map(async (r) => {
      this.#names.set(r.mac, { at: now, name: this.#names.get(r.mac)?.name ?? '' })
      for (const server of [`${r.ip}:5353`, this.http.host]) {
        const ask = new Resolver({ timeout: 1200, tries: 1 })
        ask.setServers([server])
        const name = (await ask.reverse(r.ip).catch(() => []))[0]?.replace(/\.(local|lan|home|localdomain)\.?$/i, '').slice(0, 60)
        if (name && !/^[\d.-]+$/.test(name)) { this.#names.set(r.mac, { at: now, name }); return }
      }
    }))
  }

  async wan(): Promise<WanStatus> {
    return { connected: / 0(\.0)?% packet loss| 50(\.0)?% packet loss/.test(await pingText('1.1.1.1', 2)) }
  }
}

/** Never detected: the registry falls back to it, and the owner can choose it. */
export const any: Family = { id: 'any', models: [], detect: () => null, create: (http) => new AnyRouter(http) }
