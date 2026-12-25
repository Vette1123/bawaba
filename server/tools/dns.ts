import { randomBytes } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { connect, isIPv4 } from 'node:net'

export type DnsKind = 'isp' | 'fast' | 'secure' | 'family' | 'adblock' | 'custom'
export interface DnsPreset { id: string; name: string; kind: DnsKind; ips: [string, string?] }

export const PRESETS: DnsPreset[] = [
  { id: 'we', name: 'WE (TE Data)', kind: 'isp', ips: ['163.121.128.134', '163.121.128.135'] },
  { id: 'cloudflare', name: 'Cloudflare', kind: 'fast', ips: ['1.1.1.1', '1.0.0.1'] },
  { id: 'google', name: 'Google', kind: 'fast', ips: ['8.8.8.8', '8.8.4.4'] },
  { id: 'opendns', name: 'OpenDNS', kind: 'fast', ips: ['208.67.222.222', '208.67.220.220'] },
  { id: 'controld', name: 'Control D', kind: 'fast', ips: ['76.76.2.0', '76.76.10.0'] },
  { id: 'gcore', name: 'Gcore', kind: 'fast', ips: ['95.85.95.85', '2.56.220.2'] },
  { id: 'quad9', name: 'Quad9', kind: 'secure', ips: ['9.9.9.9', '149.112.112.112'] },
  { id: 'cloudflare-security', name: 'Cloudflare Security', kind: 'secure', ips: ['1.1.1.2', '1.0.0.2'] },
  { id: 'cleanbrowsing-security', name: 'CleanBrowsing Security', kind: 'secure', ips: ['185.228.168.9', '185.228.169.9'] },
  { id: 'cloudflare-family', name: 'Cloudflare Family', kind: 'family', ips: ['1.1.1.3', '1.0.0.3'] },
  { id: 'cleanbrowsing-family', name: 'CleanBrowsing Family', kind: 'family', ips: ['185.228.168.168', '185.228.169.168'] },
  { id: 'opendns-family', name: 'OpenDNS FamilyShield', kind: 'family', ips: ['208.67.222.123', '208.67.220.123'] },
  { id: 'adguard-family', name: 'AdGuard Family', kind: 'family', ips: ['94.140.14.15', '94.140.15.16'] },
  { id: 'controld-family', name: 'Control D Family', kind: 'family', ips: ['76.76.2.4', '76.76.10.4'] },
  { id: 'adguard', name: 'AdGuard', kind: 'adblock', ips: ['94.140.14.14', '94.140.15.15'] },
  { id: 'controld-ads', name: 'Control D Ads', kind: 'adblock', ips: ['76.76.2.2', '76.76.10.2'] },
]

const POPULAR = ['www.google.com', 'www.youtube.com', 'www.facebook.com', 'web.whatsapp.com', 'www.instagram.com', 'www.tiktok.com', 'www.amazon.eg', 'www.youm7.com']
/** Parents that answer every random child with a fresh lookup, so the resolver's cache can't help. */
const UNCACHED = ['wikipedia.org', 'github.com', 'bbc.co.uk']
/** Sites on CDNs that pick a server based on who asked: a DNS far away can send you to a far server. */
const CDN = ['www.google.com', 'www.youtube.com', 'scontent.cdninstagram.com', 'www.tiktok.com', 'assets.nflxext.com', 'cdn.jsdelivr.net']

export interface DnsResult {
  id: string; name: string; kind: DnsKind; ips: string[]
  cachedMs: number | null
  uncachedMs: number | null
  connectMs: number | null // average time to reach the servers this DNS points to
  lossPct: number
  score: number | null // estimated DNS + connect cost of opening a page, ms; lower is better
}

export const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

async function ask(server: string, name: string): Promise<{ ms: number; ok: boolean; ips: string[] }> {
  const r = new Resolver({ timeout: 1500, tries: 1 })
  r.setServers([server])
  const t = performance.now()
  try {
    const ips = await r.resolve4(name)
    return { ms: performance.now() - t, ok: true, ips }
  } catch (e) {
    // "No such name" is a real answer; only silence and refusals count as failures.
    const ok = ['ENOTFOUND', 'ENODATA'].includes((e as NodeJS.ErrnoException).code ?? '')
    return { ms: performance.now() - t, ok, ips: [] }
  }
}

function connectMs(ip: string): Promise<number | null> {
  return new Promise((resolve) => {
    const t = performance.now()
    const s = connect({ host: ip, port: 443, timeout: 1500 })
    const done = (v: number | null) => { s.destroy(); resolve(v) }
    s.on('connect', () => done(performance.now() - t)).on('error', () => done(null)).on('timeout', () => done(null))
  })
}

/** A new page asks for several names, mostly cached upstream, then opens connections to the answers. */
export function scoreOf(cached: number | null, uncached: number | null, connect: number | null, lossPct: number) {
  if (cached === null || lossPct > 20) return null
  const lookup = cached * 0.8 + (uncached ?? cached * 3) * 0.2
  return Math.round((lookup + (connect ?? 100) + lossPct * 20) * 10) / 10
}

async function benchOne(p: Pick<DnsPreset, 'id' | 'name' | 'kind'> & { ips: string[] }, seen: Map<string, Promise<number | null>>): Promise<DnsResult> {
  const server = p.ips[0]!
  const cached: number[] = [], uncached: number[] = [], conns: number[] = []
  let sent = 0, lost = 0
  const run = async (name: string, into?: number[]) => {
    sent++
    const r = await ask(server, name)
    if (!r.ok) lost++
    else into?.push(r.ms)
    return r
  }
  if (!(await run(POPULAR[0]!)).ok && !(await run(POPULAR[0]!)).ok) {
    return { ...p, cachedMs: null, uncachedMs: null, connectMs: null, lossPct: 100, score: null }
  }
  for (const d of POPULAR) await run(d) // warm the upstream cache, so the timed pass is fair to small resolvers
  for (const d of POPULAR) await run(d, cached)
  for (const d of UNCACHED) await run(`${randomBytes(6).toString('hex')}.${d}`, uncached)
  for (const d of CDN) {
    const ip = (await run(d)).ips.find((i) => isIPv4(i) && !i.startsWith('0.'))
    if (!ip) continue
    if (!seen.has(ip)) seen.set(ip, (async () => median([await connectMs(ip), await connectMs(ip)].filter((x) => x !== null)))())
    const ms = await seen.get(ip)!
    if (ms !== null) conns.push(ms)
  }
  const lossPct = Math.round((lost / sent) * 100)
  const r = { cachedMs: median(cached), uncachedMs: median(uncached), connectMs: conns.length ? conns.reduce((a, b) => a + b, 0) / conns.length : null }
  return { ...p, ...r, lossPct, score: scoreOf(r.cachedMs, r.uncachedMs, r.connectMs, lossPct) }
}

export async function benchmark(extra: { id: string; name: string; ips: string[] }[], onResult: (r: DnsResult, done: number, total: number) => void): Promise<DnsResult[]> {
  const list = [...extra.map((e) => ({ ...e, kind: 'custom' as const })), ...PRESETS.map((p) => ({ ...p, ips: p.ips.filter((x) => x !== undefined) }))]
  const out: DnsResult[] = []
  const seen = new Map<string, Promise<number | null>>()
  const queue = [...list]
  // Three at a time: enough to finish quickly without the tests slowing each other down.
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const r = await benchOne(p, seen)
      out.push(r)
      onResult(r, out.length, list.length)
    }
  }))
  return out.sort((a, b) => (a.score ?? 1e9) - (b.score ?? 1e9))
}

/** True when both servers answer real names right now. Used before and after changing the router. */
export async function dnsWorks(ips: string[]): Promise<boolean> {
  const checks = await Promise.all(ips.map(async (ip) => (await ask(ip, 'www.google.com')).ok || (await ask(ip, 'www.wikipedia.org')).ok))
  return checks.every(Boolean)
}

/** Nothing lives at 192.0.2.1 (reserved for documentation). An answer from it means the provider hijacks port 53. */
export async function isIntercepted(): Promise<boolean> {
  return (await ask('192.0.2.1', 'www.google.com')).ips.length > 0
}

export async function lookup(name: string, server?: string) {
  const r = new Resolver({ timeout: 2500, tries: 1 })
  if (server) r.setServers([server])
  const t = performance.now()
  const get = <T>(p: Promise<T>) => p.catch(() => null)
  const [a, aaaa, mx, ns, txt] = await Promise.all([get(r.resolve4(name, { ttl: true })), get(r.resolve6(name)), get(r.resolveMx(name)), get(r.resolveNs(name)), get(r.resolveTxt(name))])
  return { ms: Math.round(performance.now() - t), a, aaaa, mx, ns, txt: txt?.map((x) => x.join('')) ?? null }
}
