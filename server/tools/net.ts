import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'

const sh = (cmd: string, args: string[], timeout: number) =>
  new Promise<string>((resolve) => execFile(cmd, args, { timeout, maxBuffer: 1 << 20, env: { ...process.env, LC_ALL: 'C' } }, (_e, out) => resolve(out ?? '')))

export interface PingStats { sent: number; lossPct: number; minMs: number | null; avgMs: number | null; maxMs: number | null; jitterMs: number | null }

export function parsePing(out: string, sent: number): PingStats {
  const loss = Number(out.match(/([\d.]+)% packet loss/)?.[1] ?? 100)
  const m = out.match(/= ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+) ms/)
  const [min, avg, max, dev] = m ? m.slice(1, 5).map(Number) : [null, null, null, null]
  return { sent, lossPct: loss, minMs: min!, avgMs: avg!, maxMs: max!, jitterMs: dev! }
}

export async function ping(host: string, count = 5, extra: string[] = []): Promise<PingStats> {
  return parsePing(await sh('/sbin/ping', ['-n', '-q', '-c', String(count), '-i', '0.2', '-W', '1500', ...extra, host], count * 1000 + 3000), count)
}

export type Verdict = 'excellent' | 'good' | 'wifi' | 'line' | 'router_down' | 'offline'
/** Splits "the internet is slow" into Wi-Fi, line or router. */
export function verdict(gw: PingStats, net: PingStats): Verdict {
  if (gw.lossPct === 100 && net.lossPct === 100) return 'router_down'
  if (net.lossPct === 100) return 'offline'
  if (gw.lossPct > 5 || (gw.avgMs ?? 0) > 25) return 'wifi'
  if (net.lossPct > 5 || (net.avgMs ?? 0) - (gw.avgMs ?? 0) > 120) return 'line'
  return (net.avgMs ?? 0) < 80 && net.lossPct === 0 ? 'excellent' : 'good'
}

export async function quickCheck(gateway: string) {
  const [gw, net] = await Promise.all([ping(gateway, 10), ping('1.1.1.1', 10)])
  return { gateway: gw, internet: net, verdict: verdict(gw, net) }
}

const jxa = async <T>(script: string, timeout: number): Promise<T | null> => {
  try { return JSON.parse(await sh('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], timeout)) as T } catch { return null }
}
const WIDTH = [20, 20, 40, 80, 160]

export interface Signal { rssi: number; noise: number; linkMbps: number; channel: number; band: '2.4' | '5' | '6'; widthMhz: number; quality: number }
export const quality = (rssi: number) => Math.max(0, Math.min(100, Math.round(((rssi + 90) / 45) * 100)))

export async function wifiSignal(): Promise<Signal | null> {
  const r = await jxa<Record<string, string | number>>(`ObjC.import("CoreWLAN");var i=$.CWWiFiClient.sharedWiFiClient.interface,c=i.wlanChannel;
    JSON.stringify({rssi:+i.rssiValue,noise:+i.noiseMeasurement,tx:+i.transmitRate,ch:+c.channelNumber,b:+c.channelBand,w:+c.channelWidth})`, 5000)
  if (!r?.ch || !r.rssi) return null
  return { rssi: +r.rssi, noise: +r.noise!, linkMbps: +r.tx!, channel: +r.ch, band: (['2.4', '2.4', '5', '6'] as const)[+r.b!] ?? '5', widthMhz: WIDTH[+r.w!] ?? 20, quality: quality(+r.rssi) }
}

export interface Neighbor { channel: number; band: '2.4' | '5' | '6'; widthMhz: number; rssi: number }
export async function wifiScan(): Promise<Neighbor[]> {
  const rows = await jxa<number[][]>(`ObjC.import("CoreWLAN");var s=$.CWWiFiClient.sharedWiFiClient.interface.scanForNetworksWithNameError($(),$());
    JSON.stringify(s.allObjects.js.map(function(n){var c=n.wlanChannel;return [+c.channelNumber,+c.channelBand,+c.channelWidth,+n.rssiValue]}))`, 20_000)
  return (rows ?? []).map(([ch, b, w, rssi]) => ({ channel: ch!, band: (['2.4', '2.4', '5', '6'] as const)[b!] ?? '5', widthMhz: WIDTH[w!] ?? 20, rssi: rssi! }))
}

/**
 * Interference per candidate channel, weighted by signal strength. `own` (this router's channel and signal) is removed once,
 * because the scan sees the user's own network too.
 */
export function rateChannels(all: Neighbor[], band: '2.4' | '5', own?: { channel: number; rssi: number }) {
  const seen = all.filter((n) => n.band === band)
  if (own) {
    const i = seen.findIndex((n) => n.channel === own.channel && Math.abs(n.rssi - own.rssi) <= 12)
    if (i >= 0) seen.splice(i, 1)
  }
  const candidates = band === '2.4' ? [1, 6, 11] : [36, 52, 100, 149]
  const reach = band === '2.4' ? 4 : 0
  return candidates.map((c) => ({
    channel: c,
    neighbors: seen.filter((n) => (band === '2.4' ? Math.abs(n.channel - c) <= reach : block5(n.channel) === c)).length,
    load: Math.round(seen.reduce((sum, n) => {
      const overlap = band === '2.4' ? Math.max(0, 1 - Math.abs(n.channel - c) / 5) : block5(n.channel) === c ? 1 : 0
      return sum + overlap * Math.max(0, n.rssi + 95)
    }, 0)),
  })).sort((a, b) => a.load - b.load)
}
/** First channel of the 80 MHz block a 5 GHz channel sits in. */
const block5 = (ch: number) => (ch >= 149 ? 149 : ch >= 132 ? 132 : ch >= 116 ? 116 : ch >= 100 ? 100 : ch >= 52 ? 52 : 36)

export async function traceroute(host: string): Promise<{ hop: number; ip: string | null; ms: number | null }[]> {
  const out = await sh('/usr/sbin/traceroute', ['-n', '-q', '1', '-w', '1', '-m', '20', host], 40_000)
  return out.split('\n').flatMap((l) => {
    const m = l.match(/^\s*(\d+)\s+(?:\*|([\d.]+)\s+([\d.]+) ms)/)
    return m ? [{ hop: Number(m[1]), ip: m[2] ?? null, ms: m[3] ? Number(m[3]) : null }] : []
  })
}

/** Largest packet that crosses the line unsplit. PPPoE lines should land on 1492. */
export async function findMtu(): Promise<number | null> {
  let lo = 1200, hi = 1500
  const fits = async (mtu: number) => (await ping('1.1.1.1', 2, ['-D', '-s', String(mtu - 28)])).lossPct < 100
  if (!(await fits(lo))) return null
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (await fits(mid)) lo = mid
    else hi = mid - 1
  }
  return lo
}

export async function wake(mac: string, broadcast: string) {
  const b = Buffer.from(mac.replaceAll(':', ''), 'hex')
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => b)])
  await new Promise<void>((resolve, reject) => {
    const s = createSocket('udp4')
    s.bind(() => { s.setBroadcast(true); s.send(packet, 9, broadcast, (e) => { s.close(); if (e) reject(e); else resolve() }) })
  })
}

export async function publicIp(): Promise<{ ip: string; country: string; edge: string } | null> {
  const t = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(6000) }).then((r) => r.text()).catch(() => '')
  const v = Object.fromEntries(t.split('\n').map((l) => l.split('=') as [string, string]))
  return v.ip ? { ip: v.ip, country: v.loc ?? '', edge: v.colo ?? '' } : null
}
/** Carrier NAT: the router's own WAN address is not the one the internet sees, so port forwarding can't work. */
export const behindCgnat = (wanIp: string | undefined, seen: string | undefined) =>
  !!wanIp && (/^(10\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(wanIp) || (!!seen && /^[\d.]+$/.test(seen) && seen !== wanIp))
