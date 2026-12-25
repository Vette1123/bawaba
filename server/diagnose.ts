import type { Snapshot } from './session.ts'
import { macLabel, type LanSettings, type Toggle, type WifiNetwork } from './drivers/types.ts'
import { suits, type DnsFilter } from './dns-filters.ts'
import type { DnsResult } from './tools/dns.ts'
import type { Neighbor, PingStats, Signal, Verdict } from './tools/net.ts'
import { rateChannels } from './tools/net.ts'
import type { SpeedResult } from './tools/speed.ts'

/** Pure rules: measurements in, findings out. Wording lives in the UI (English and Arabic), keyed by finding id. */
export type Impact = 'none' | 'wifi' | 'offline'
export interface Action { method: string; args: Record<string, unknown>; impact: Impact }
export interface Finding {
  id: string
  area: 'dns' | 'wifi' | 'security' | 'line' | 'router' | 'devices'
  level: 'urgent' | 'fix' | 'tip' | 'good'
  data: Record<string, string | number | boolean | null>
  action?: Action
  key: string // stable per target, so a dismissed tip stays dismissed
}

export interface Context {
  dnsFilters: DnsFilter[]
  capabilities: string[]
  snapshot: Pick<Snapshot, 'info' | 'devices' | 'line' | 'wan'>
  wifi?: WifiNetwork[]
  lan?: LanSettings
  toggles?: Toggle[]
  signal?: Signal | null
  neighbors?: Neighbor[]
  dns?: DnsResult[] // includes id 'router': the router's own relay with whatever it uses now
  dnsIntercepted?: boolean
  check?: { gateway: PingStats; internet: PingStats; verdict: Verdict }
  mtu?: number | null
  cgnat?: boolean
  speed?: SpeedResult | null
  outages24h?: number
}

const round = (n: number) => Math.round(n)

export function currentDns(ctx: Pick<Context, 'lan' | 'dns'>): DnsResult | undefined {
  if (!ctx.lan || ctx.lan.dnsAuto || !ctx.lan.dns.length) return ctx.dns?.find((r) => r.id === 'router')
  return ctx.dns?.find((r) => r.id !== 'router' && r.ips.includes(ctx.lan!.dns[0]!))
}

export function bestDns(results: DnsResult[], want: DnsFilter[]): DnsResult | undefined {
  return results.filter((r) => suits(r.id, want) && r.score !== null).sort((a, b) => a.score! - b.score!)[0]
}

function dns(ctx: Context): Finding[] {
  if (!ctx.dns?.length) return []
  const out: Finding[] = []
  const cur = currentDns(ctx)
  const best = bestDns(ctx.dns, ctx.dnsFilters)
  const setTo = (r: DnsResult): Action | undefined => (ctx.capabilities.includes('setLan')
    ? { method: 'setLan', args: r.id === 'router' ? { dnsAuto: true } : { dnsAuto: false, dns: r.ips }, impact: 'none' } : undefined)
  if (ctx.dnsIntercepted) out.push({ id: 'dns_intercepted', key: 'dns_intercepted', area: 'dns', level: 'fix', data: {} })
  if (!best) return out
  const data = { to: best.name, ip: best.ips.join(', '), toMs: round(best.score!), from: cur?.name ?? null, fromMs: cur?.score != null ? round(cur.score) : null }
  if (cur && (cur.score === null || cur.lossPct >= 20)) {
    out.push({ id: 'dns_failing', key: 'dns_failing', area: 'dns', level: 'urgent', data: { ...data, lossPct: cur.lossPct }, action: setTo(best) })
  } else if (cur && ctx.dnsFilters.length && !suits(cur.id, ctx.dnsFilters)) {
    out.push({ id: 'dns_goal', key: `dns_goal:${ctx.dnsFilters.join('+')}`, area: 'dns', level: 'fix', data: { ...data, filters: ctx.dnsFilters.join(', '), costMs: round(best.score! - cur.score!) }, action: setTo(best) })
  } else if (!cur || cur.score! - best.score! >= Math.max(10, cur.score! * 0.15)) {
    // Small gaps are noise between runs; switching for them would flap every night.
    out.push({ id: 'dns_faster', key: `dns_faster:${best.id}`, area: 'dns', level: 'fix', data, action: setTo(best) })
  } else {
    out.push({ id: 'dns_good', key: 'dns_good', area: 'dns', level: 'good', data: { ...data, to: cur.name, toMs: round(cur.score!) } })
  }
  return out
}

function wifi(ctx: Context): Finding[] {
  const out: Finding[] = []
  const can = ctx.capabilities.includes('setWifi')
  const act = (w: WifiNetwork, patch: Record<string, unknown>): Action | undefined => (can ? { method: 'setWifi', args: { id: w.id, patch }, impact: 'wifi' } : undefined)
  for (const w of ctx.wifi ?? []) {
    if (!w.enabled) continue
    const data = { ssid: w.ssid, band: w.band }
    if (w.security && /none|open|wep|^basic/i.test(w.security)) {
      out.push({ id: 'wifi_open', key: `wifi_open:${w.id}`, area: 'security', level: 'urgent', data: { ...data, security: w.security } })
    } else if (w.security && /wpa/i.test(w.security) && !/wpa(2|3|\/wpa2)|11i/i.test(w.security)) {
      out.push({ id: 'wifi_old_security', key: `wifi_old_security:${w.id}`, area: 'security', level: 'fix', data: { ...data, security: w.security } })
    }
    if (w.wps) out.push({ id: 'wps_on', key: `wps_on:${w.id}`, area: 'security', level: 'fix', data, action: act(w, { wps: false }) })
    if (w.password && (w.password.length < 10 || /^\d+$/.test(w.password))) out.push({ id: 'wifi_weak_password', key: `wifi_weak_password:${w.id}`, area: 'security', level: 'tip', data })
    if (w.guest || !ctx.neighbors?.length) continue
    const live = ctx.signal && ctx.signal.band === w.band ? ctx.signal : null
    const channel = w.channel || live?.channel
    if (!channel) continue
    const ranked = rateChannels(ctx.neighbors, w.band, live ? { channel, rssi: live.rssi } : undefined)
      .filter((r) => !w.channelOptions?.length || w.channelOptions.includes(r.channel))
    const now = ranked.find((r) => (w.band === '2.4' ? r.channel === channel : sameBlock(r.channel, channel)))
    const best = ranked[0]
    // 5 GHz has room: only move off a block that is really crowded.
    const gap = w.band === '2.4' ? 25 : 60
    if (best && now && best.channel !== now.channel && now.load - best.load >= gap) {
      out.push({ id: 'wifi_channel', key: `wifi_channel:${w.id}`, area: 'wifi', level: 'fix', data: { ...data, from: channel, to: best.channel, neighbors: now.neighbors }, action: act(w, { channel: best.channel }) })
    } else if (best && now) {
      out.push({ id: 'wifi_channel_good', key: `wifi_channel_good:${w.id}`, area: 'wifi', level: 'good', data: { ...data, from: channel } })
    }
  }
  if (ctx.signal) {
    const { rssi, band, linkMbps } = ctx.signal
    if (rssi < -72) out.push({ id: 'signal_weak', key: 'signal_weak', area: 'wifi', level: 'tip', data: { rssi, band, linkMbps } })
    if (band === '2.4' && rssi > -60 && ctx.wifi?.some((w) => w.band === '5' && w.enabled)) out.push({ id: 'use_5ghz', key: 'use_5ghz', area: 'wifi', level: 'tip', data: { linkMbps } })
  }
  return out
}
const sameBlock = (a: number, b: number) => Math.floor((a - 36) / 16) === Math.floor((b - 36) / 16)

function line(ctx: Context): Finding[] {
  const out: Finding[] = []
  const l = ctx.snapshot.line
  if (l?.kind === 'dsl' && l.up) {
    if (l.snrDownDb !== undefined && l.snrDownDb < 6) out.push({ id: 'line_noise', key: 'line_noise', area: 'line', level: 'fix', data: { snr: l.snrDownDb } })
    else if (l.snrDownDb !== undefined) out.push({ id: 'line_good', key: 'line_good', area: 'line', level: 'good', data: { snr: l.snrDownDb, mbps: round((l.downKbps ?? 0) / 1000) } })
  }
  if (l?.kind === 'fiber' && l.rxPowerDbm !== undefined) {
    const weak = l.rxPowerDbm < -27 || l.rxPowerDbm > -8
    out.push({ id: weak ? 'fiber_weak' : 'fiber_good', key: 'fiber', area: 'line', level: weak ? 'fix' : 'good', data: { rx: l.rxPowerDbm } })
  }
  const sync = (l?.downKbps ?? 0) / 1000
  if (ctx.speed && sync && ctx.speed.downMbps < sync * 0.6) {
    // Below the link's own Wi-Fi rate means the air is the bottleneck, not the line.
    const wifiLimited = !!ctx.signal && ctx.signal.linkMbps * 0.5 < sync
    out.push({ id: wifiLimited ? 'speed_wifi' : 'speed_low', key: 'speed_low', area: wifiLimited ? 'wifi' : 'line', level: 'tip', data: { got: ctx.speed.downMbps, sync: round(sync) } })
  }
  if (ctx.speed?.grade && /[CDF]/.test(ctx.speed.grade)) out.push({ id: 'bufferbloat', key: 'bufferbloat', area: 'line', level: 'tip', data: { grade: ctx.speed.grade, idle: ctx.speed.idleMs, loaded: ctx.speed.loadedMs } })
  if ((ctx.outages24h ?? 0) >= 3) out.push({ id: 'outages', key: 'outages', area: 'line', level: 'fix', data: { count: ctx.outages24h! } })
  if (ctx.check && ctx.check.verdict !== 'excellent' && ctx.check.verdict !== 'good') {
    out.push({ id: `check_${ctx.check.verdict}`, key: 'check', area: ctx.check.verdict === 'wifi' ? 'wifi' : 'line', level: ctx.check.verdict === 'offline' ? 'urgent' : 'fix', data: { gw: ctx.check.gateway.avgMs, net: ctx.check.internet.avgMs, loss: ctx.check.internet.lossPct } })
  }
  if (ctx.cgnat) out.push({ id: 'cgnat', key: 'cgnat', area: 'line', level: 'tip', data: {} })
  if (ctx.mtu && ctx.mtu < 1492) out.push({ id: 'mtu_low', key: 'mtu_low', area: 'line', level: 'tip', data: { mtu: ctx.mtu } })
  return out
}

function router(ctx: Context): Finding[] {
  const out: Finding[] = []
  const i = ctx.snapshot.info
  const days = Math.floor((i?.uptimeSec ?? 0) / 86_400)
  if ((i?.memPct ?? 0) >= 90 || days >= 30) {
    out.push({ id: 'restart_due', key: 'restart_due', area: 'router', level: 'tip', data: { days, mem: i?.memPct ?? null }, action: ctx.capabilities.includes('reboot') ? { method: 'reboot', args: {}, impact: 'offline' } : undefined })
  }
  if ((i?.temperatureC ?? 0) >= 75) out.push({ id: 'hot', key: 'hot', area: 'router', level: 'fix', data: { c: i!.temperatureC! } })
  for (const t of ctx.toggles ?? []) {
    const off = (id: string, level: 'fix' | 'tip'): Finding => ({ id, key: id, area: 'security', level, data: {}, action: { method: 'setToggle', args: { id: t.id, value: '0' }, impact: 'none' } })
    if (t.id === 'remote_access' && t.value === '1') out.push(off('remote_access_on', 'fix'))
    if (t.id === 'upnp' && t.value === '1') out.push({ ...off('upnp_on', 'tip') })
    if (t.id === 'firewall' && t.value === 'off' && t.options.includes('low')) out.push({ id: 'firewall_off', key: 'firewall_off', area: 'security', level: 'tip', data: {}, action: { method: 'setToggle', args: { id: t.id, value: 'low' }, impact: 'none' } })
  }
  const fresh = ctx.snapshot.devices.filter((d) => d.isNew && d.online)
  if (fresh.length) out.push({ id: 'new_devices', key: `new_devices:${fresh.map((d) => d.mac).sort().join()}`, area: 'devices', level: 'tip', data: { count: fresh.length, name: fresh[0]!.name || macLabel(fresh[0]!.mac) } })
  return out
}

const RANK = { urgent: 0, fix: 1, tip: 2, good: 3 }
export function diagnose(ctx: Context): Finding[] {
  return [...dns(ctx), ...wifi(ctx), ...line(ctx), ...router(ctx)].sort((a, b) => RANK[a.level] - RANK[b.level])
}
export const healthScore = (f: Finding[]) => Math.max(0, 100 - f.reduce((n, x) => n + { urgent: 30, fix: 10, tip: 3, good: 0 }[x.level], 0))

export interface Autopilot { on: boolean; dns: boolean; wifi: boolean; security: boolean; restart: boolean; quietStart: number; quietEnd: number }
/** What the assistant may do by itself right now. Anything that drops connections waits for the quiet hours. */
export function mayApply(f: Finding, a: Autopilot, at: Date): boolean {
  if (!a.on || !f.action || f.level === 'good') return false
  const allowed = f.action.method === 'reboot' ? a.restart : f.area === 'dns' ? a.dns : f.area === 'wifi' ? a.wifi : f.area === 'security' ? a.security && f.level !== 'tip' : false
  if (!allowed) return false
  if (f.action.impact === 'none') return true
  const h = at.getHours()
  return a.quietStart < a.quietEnd ? h >= a.quietStart && h < a.quietEnd : h >= a.quietStart || h < a.quietEnd
}
