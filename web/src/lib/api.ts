import { keepPreviousData, QueryClient, useQuery } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { macLabel as label } from '../../../server/drivers/types.ts'
import type { Snapshot } from '../../../server/session.ts'
import { track } from './live.ts'

export type * from '../../../server/session.ts'
export type { Finding, Autopilot } from '../../../server/diagnose.ts'
import type { DnsFilter } from '../../../server/dns-filters.ts'
export type { DnsFilter }
export type { DnsResult, DnsPreset } from '../../../server/tools/dns.ts'
export type { SpeedResult } from '../../../server/tools/speed.ts'
export type { Signal, Neighbor, Verdict, PingStats } from '../../../server/tools/net.ts'
export type { Ddns, Dmz, LineStats, MobileInfo, OffHours, Sms, WifiNetwork, LanSettings, PortForward, Toggle } from '../../../server/drivers/types.ts'
export type { Schedule } from '../../../server/access.ts'

export const DEMO = import.meta.env.MODE === 'demo' || new URLSearchParams(location.search).has('demo')
/** Inside the Android app, where the engine sits in the same phone and `phone.ts` asks it. */
export const APP = import.meta.env.VITE_APP === '1'

export class ApiError extends Error {
  code: string
  detail: Record<string, unknown>
  constructor(code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

function refuse(e?: { code?: string; message?: string; detail?: Record<string, unknown> }): never {
  if (e?.code === 'app_locked') void queryClient.invalidateQueries({ queryKey: ['/state'] })
  throw new ApiError(e?.code ?? 'internal', e?.message ?? 'Bawaba did not answer.', e?.detail)
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  if (DEMO) return (await import('./demo.ts')).demoRequest(method, path, body) as Promise<T>
  if (APP) {
    const r = await (await import('./phone.ts')).ask(method, path, body)
    return r.error ? refuse(r.error) : r.ok as T
  }
  let r: Response
  try {
    r = await fetch(`/api${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-bawaba': '1' }, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined })
  } catch {
    throw new ApiError('app_down', 'Bawaba is not running.')
  }
  const data = await r.json().catch(() => null)
  return r.ok ? data as T : refuse(data?.error)
}
export const get = <T>(path: string) => request<T>('GET', path)
export const post = <T = unknown>(path: string, body?: unknown) => request<T>('POST', path, body)
export const call = <T = unknown>(method: string, args?: Record<string, unknown>) => post<T>('/call', { method, args })

/** The phone this app is open on, so it is never offered a way to cut itself off. */
export const me: { mac: string | null } = { mac: null }
/** Without a sign-in the Android app knows devices by their IP address only. */
export const macLabel = (mac: string) => (APP ? label(mac) : mac)
export const isMine = (d: { mac: string; isSelf: boolean }) => d.isSelf || d.mac === me.mac

export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000, refetchOnWindowFocus: false } } })
export const refresh = (...paths: string[]) => Promise.all(paths.map((p) => queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(p) })))
export const useGet = <T>(path: string, opts: { enabled?: boolean; every?: number } = {}) =>
  useQuery<T, ApiError>({ queryKey: [path], queryFn: () => get<T>(path), enabled: opts.enabled ?? true, refetchInterval: opts.every, placeholderData: keepPreviousData })
export const useCall = <T>(method: string, enabled = true, every?: number) =>
  useQuery<T, ApiError>({ queryKey: [`call:${method}`], queryFn: () => call<T>(method), enabled, refetchInterval: every })

// ---- live stream

export const SITE = 'https://bawaba.mohamedgado.com'
export const APK = 'https://github.com/Vette1123/bawaba/releases/latest/download/bawaba.apk'
/** Google Play answers 404 to everyone outside a closed test, so until Bawaba is public there its button asks to join. Then: play.google.com/store/apps/details?id=com.mohamedgado.bawaba */
export const PLAY = 'mailto:hello@mohamedgado.com?subject=Bawaba%20on%20Google%20Play&body=The%20Google%20account%20on%20my%20phone%3A%20'
/** What Android allows, in the app only. `wifi` is whether the phone is on a home network. */
export interface Phone { version: string; wifi: boolean; network: boolean; alerts: boolean; location: boolean; battery: boolean; store: boolean }
type Events = { phone: Phone; fresh: string | null; snapshot: Snapshot | null; checkup: { step: string | null }; report: unknown; dns: unknown; speed: unknown; online: boolean }
const state: Partial<Events> = {}
const subs = new Set<() => void>()
export function push<K extends keyof Events>(type: K, data: Events[K]) {
  const before = state.snapshot?.error?.code
  state[type] = data
  if (type === 'snapshot') {
    track(data as Snapshot | null)
    // Contact is back, or Bawaba waits for the owner: a page that failed asks again. Never after a refused password, each try counts.
    const now = state.snapshot?.error?.code
    if (now !== before && (!now || now === 'unsure')) void queryClient.refetchQueries({ type: 'active', predicate: (q) => q.state.status === 'error' })
  }
  if (type === 'report') void refresh('/assistant')
  for (const s of subs) s()
}
export function useLive<K extends keyof Events>(type: K): Events[K] | undefined {
  const now = () => state[type] as Events[K] | undefined
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, now, now)
}
export function useStream(on: boolean) {
  useEffect(() => {
    // The app's engine sends its events from the start, whichever screen is open.
    if (!on || (APP && !DEMO)) return
    if (DEMO) { let stop = () => {}; void import('./demo.ts').then((d) => (stop = d.demoStream(push))); return () => stop() }
    let es: EventSource
    const open = () => {
      es = new EventSource('/api/stream')
      for (const t of ['snapshot', 'checkup', 'report', 'dns', 'speed'] as const) es.addEventListener(t, (e) => push(t, JSON.parse((e as MessageEvent).data)))
      es.onopen = () => push('online', true)
      // Also how a page that is left open learns that Bawaba was locked.
      es.onerror = () => { push('online', false); void refresh('/state') }
    }
    // Phones freeze the stream in the background without closing it, so coming back starts a new one.
    let hidden = 0
    const wake = () => { if (document.visibilityState === 'hidden') hidden = Date.now(); else if (hidden && Date.now() - hidden > 10_000) { es.close(); open(); void refresh('/') } }
    open()
    document.addEventListener('visibilitychange', wake)
    return () => { document.removeEventListener('visibilitychange', wake); es.close() }
  }, [on])
}

// ---- when Android is what stands in the way

const REMEDY: Record<string, ['allow', 'location' | 'network'] | ['settings', string]> = {
  needs_location: ['allow', 'location'], needs_network: ['allow', 'network'], location_off: ['settings', 'gps'], needs_lock: ['settings', 'security'],
}
/** Opens the Android question or page that clears this error. */
export function remedy(code: string) {
  const r = APP ? REMEDY[code] : undefined
  return r && (async () => { const p = await import('./phone.ts'); await (r[0] === 'allow' ? p.allow(r[1]) : p.settings(r[1])) })
}

// ---- shapes the server returns that have no exported type

export interface AppState {
  locked: boolean
  phone: { mac: string | null } | null
  active: string | null
  /** A sign-in Bawaba started by itself: under way, or how the last one failed. */
  auto: import('../../../server/autosign.ts').AutoStatus | null
  gateway: string | null
  nativeKey: string
  routers: { id: string; host: string; family: string; model: string; name: string | null; username: string | null; last_used: number; /** This Mac is on it now. */ here: boolean; /** Its password is in the Keychain. */ saved: boolean; /** In use without signing in. */ watching?: boolean; /** Signs in by itself although this router does not say which one it is. */ always?: boolean; /** The router said no to it last time. */ refused: boolean; /** Bawaba cannot sign in to this model. */ unsupported?: boolean }[]
  supported: { id: string; models: string[] }[]
  settings: {
    notifications: boolean; appLock: boolean; dnsFilters: DnsFilter[]; autopilot: import('../../../server/diagnose.ts').Autopilot
    customDns: { name: string; ips: string[] }[]; onboarded: boolean; ai: 'off' | 'read' | 'full'
    /** Whether the app keeps watching the network once it is closed. */
    watch: boolean
    /** The company behind this line, once known. */
    isp: import('./say.ts').Isp | null
    /** Opens when the owner signs in to the Mac. */
    atLogin: boolean
    root: string
  }
}
export interface Health { points: { at: number; gw: number | null; net: number | null; loss: number }[]; outages: { at: number; minutes: number; /** Not over yet. */ going?: boolean }[] }
export interface Usage { from: number; days: number; rows: { hour: number; rx: number; tx: number; online_sec: number }[] }
export interface UsageByDevice { mac: string; name: string; rx: number; tx: number; online_sec: number }
export interface LogEvent { id: number; at: number; kind: string; data: Record<string, string | number | boolean | null> }
export interface AssistantState {
  report: import('../../../server/assistant.ts').Report | null
  history: { id: number; at: number; finding: string; by: string; data: Record<string, string | number | null>; result: string; canUndo: boolean }[]
  autopilot: AppState['settings']['autopilot']
}
export interface Scan {
  near: { channel: number; band: string; rssi: number }[]
  own: import('../../../server/tools/net.ts').Signal | null
  best24: { channel: number; neighbors: number; load: number }[]
  best5: { channel: number; neighbors: number; load: number }[]
}
