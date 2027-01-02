import { call, type By } from './calls.ts'
import { db, runs, saveRun, setting } from './db.ts'
import type { DnsFilter } from './dns-filters.ts'
import { diagnose, healthScore, mayApply, type Action, type Autopilot, type Context, type Finding } from './diagnose.ts'
import { RouterError, type LanSettings, type WifiNetwork } from './drivers/types.ts'
import { emit, everyPoll, session } from './session.ts'
import { notify } from './notify.ts'
import { benchmark, dnsWorks, isIntercepted, type DnsResult } from './tools/dns.ts'
import { behindCgnat, findMtu, ping, publicIp, quickCheck, wifiScan, wifiSignal } from './tools/net.ts'
import type { SpeedResult } from './tools/speed.ts'

export const autopilot = (): Autopilot => ({ on: false, dns: true, wifi: true, security: true, restart: false, quietStart: 3, quietEnd: 6, ...setting.get<Partial<Autopilot>>('autopilot', {}) })
/** Bawaba 1.0 asked for a single goal; that choice still counts. */
const OLD_GOAL: Record<string, DnsFilter[]> = { secure: ['malware'], family: ['adult'], adblock: ['ads'] }
export const dnsFilters = () => setting.get<DnsFilter[]>('dnsFilters', OLD_GOAL[setting.get('dnsGoal', '')] ?? [])

export interface Report { at: number; score: number; findings: Finding[]; dns?: DnsResult[] }
/** On disk, because Android ends the app whenever it likes, and a network that was checked must not read as never checked. */
export const lastReport = (id = session.router?.id) => (id ? setting.get<Report | null>(`report:${id}`, null) : null)
function keep(id: string, report: Report) {
  setting.set(`report:${id}`, report)
  if (id === session.router?.id) emit('report', report)
}
/** What was dealt with leaves the last report, and its score follows. */
function settled(id: string | undefined, key: string) {
  const report = lastReport(id)
  if (!id || !report) return
  const findings = report.findings.filter((f) => f.key !== key)
  keep(id, { ...report, findings, score: healthScore(findings) })
}
let busy: Promise<Report> | null = null

const dismissed = () => new Set(setting.get<string[]>('dismissed', []))
export function dismiss(key: string, on: boolean) {
  const s = dismissed()
  if (on) s.add(key)
  else s.delete(key)
  setting.set('dismissed', [...s].slice(-200))
  if (on) settled(session.router?.id, key)
}

export async function benchmarkDns(onResult: (r: DnsResult, done: number, total: number) => void = () => {}): Promise<DnsResult[]> {
  const host = session.router?.host
  const custom = setting.get<{ name: string; ips: string[] }[]>('customDns', []).map((c, i) => ({ id: `custom-${i}`, ...c }))
  const res = await benchmark([...(host ? [{ id: 'router', name: 'Router automatic', ips: [host] }] : []), ...custom], onResult)
  saveRun(session.router?.id ?? null, 'dns', res)
  return res
}
export const lastRun = <T>(kind: 'dns' | 'speed') => runs<T>(session.router?.id ?? null, kind)[0] ?? null

/** Full checkup. Steps are announced as they run; one failing probe never sinks the rest. */
export function checkup(): Promise<Report> {
  busy ??= run().finally(() => { busy = null })
  return busy
}
async function run(): Promise<Report> {
  const { driver, router } = session.need()
  const step = async <T>(name: string, f: () => Promise<T>): Promise<T | undefined> => {
    emit('checkup', { step: name })
    try { return await f() } catch (e) { console.error(`checkup ${name}:`, (e as Error).message); return undefined }
  }
  await session.poll()
  const check = await step('line', () => quickCheck(router.host))
  const signal = await step('wifi', wifiSignal)
  const neighbors = await step('wifi', wifiScan)
  const wifi = driver.wifi && (await step('settings', () => session.turn(() => driver.wifi!())))
  const lan = driver.lan && (await step('settings', () => session.turn(() => driver.lan!())))
  const toggles = driver.toggles && (await step('settings', () => session.turn(() => driver.toggles!())))
  const dns = await step('dns', () => benchmarkDns())
  const dnsIntercepted = await step('dns', isIntercepted)
  const [mtu, pub] = (await step('internet', () => Promise.all([findMtu(), publicIp()]))) ?? [undefined, undefined]
  const speed = lastRun<SpeedResult>('speed')
  const s = session.snapshot
  if (!s || s.router.id !== router.id) throw new RouterError('expired', 'Signed out during the checkup.')
  const outages = (db.prepare("SELECT count(*) AS n FROM events WHERE router = ? AND kind = 'internet_up' AND at > ?").get(router.id, Date.now() - 86_400_000) as { n: number }).n
  const hidden = dismissed()
  const findings = diagnose({
    dnsFilters: dnsFilters(), capabilities: session.capabilities, snapshot: s, wifi: wifi || undefined, lan: lan || undefined, toggles: toggles || undefined,
    signal, neighbors, dns, dnsIntercepted, check, mtu, cgnat: behindCgnat(s.wan?.ip, pub?.ip), outages24h: outages,
    speed: speed && Date.now() - speed.at < 86_400_000 ? speed.data : null,
  } satisfies Context).filter((f) => !hidden.has(f.key))
  const report: Report = { at: Date.now(), findings, score: healthScore(findings), dns }
  setting.set(`checked:${router.id}`, report.at)
  emit('checkup', { step: null })
  keep(router.id, report)
  return report
}

// ---- applying

async function undoFor(a: Action): Promise<Action | null> {
  const { driver } = session.need()
  if (a.method === 'setLan') {
    const l: LanSettings = await session.turn(() => driver.lan!())
    return { ...a, args: l.dnsAuto ? { dnsAuto: true } : { dnsAuto: false, dns: l.dns } }
  }
  if (a.method === 'setWifi') {
    const w: WifiNetwork | undefined = (await session.turn(() => driver.wifi!())).find((x) => x.id === a.args.id)
    const patch = a.args.patch as Record<string, unknown>
    return w ? { ...a, args: { id: w.id, patch: Object.fromEntries(Object.keys(patch).map((k) => [k, w[k as keyof WifiNetwork]])) } } : null
  }
  if (a.method === 'setToggle') {
    const t = (await session.turn(() => driver.toggles!())).find((x) => x.id === a.args.id)
    return t ? { ...a, args: { id: t.id, value: t.value } } : null
  }
  return null
}

/** Wait until this Mac can reach the router again (Wi-Fi restarts take a while; a reboot takes minutes). */
async function settle(a: Action): Promise<boolean> {
  if (a.impact === 'none') return true
  const { router } = session.need()
  const end = Date.now() + (a.impact === 'offline' ? 300_000 : 90_000)
  await new Promise((r) => setTimeout(r, a.impact === 'offline' ? 30_000 : 6_000))
  while (Date.now() < end) {
    if ((await ping(router.host, 2)).lossPct < 100) return true
    await new Promise((r) => setTimeout(r, 3000))
  }
  return false
}

async function healthy(a: Action): Promise<boolean> {
  if (a.method === 'setLan' && Array.isArray(a.args.dns)) return dnsWorks(a.args.dns as string[])
  const { router } = session.need()
  return (await ping(router.host, 5)).lossPct < 40
}

export async function apply(key: string, by: By) {
  const f = lastReport()?.findings.find((x) => x.key === key)
  if (!f?.action) throw new RouterError('invalid', 'That recommendation is out of date. Run the checkup again.')
  const { router } = session.need()
  const a = f.action
  // Never point a whole house at a server that is not answering.
  if (a.method === 'setLan' && !(await healthy(a))) throw new RouterError('rejected', 'That DNS is not answering right now, so nothing was changed.')
  const undo = await undoFor(a)
  let result: 'applied' | 'rolled_back' = 'applied'
  await call(a.method, a.args, by)
  // Written down before the check: a change that puts the router out of reach must still be there to undo later.
  const { lastInsertRowid: row } = db.prepare("INSERT INTO actions (router, at, finding, by, data, undo, result) VALUES (?, ?, ?, ?, ?, ?, 'applied')")
    .run(router.id, Date.now(), f.id, by, JSON.stringify(f.data), undo && JSON.stringify(undo))
  const good = (await settle(a)) && (await healthy(a))
  if (!good && undo) {
    // `stuck` until the undo is through, so the autopilot does not try the same thing again and the owner can undo it.
    // Nothing to do when the owner undid it meanwhile.
    if (db.prepare("UPDATE actions SET result = 'stuck' WHERE id = ? AND undo IS NOT NULL").run(row).changes) await call(undo.method, undo.args, by)
    result = 'rolled_back'
    db.prepare("UPDATE actions SET undo = NULL, result = 'rolled_back' WHERE id = ?").run(row)
  }
  settled(router.id, key)
  if (by === 'assistant') notify(result === 'applied' ? 'improved' : 'undone', {}, 'assistant')
  return { result }
}

export const history = (router: string) => (db.prepare('SELECT * FROM actions WHERE router = ? ORDER BY id DESC LIMIT 50').all(router) as { data: string; undo: string | null }[])
  .map(({ undo, ...r }) => ({ ...r, data: JSON.parse(r.data), canUndo: !!undo }))

export async function undo(id: number) {
  const row = db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as { router: string; undo: string | null } | undefined
  if (!row?.undo || row.router !== session.router?.id) throw new RouterError('invalid', 'That change can no longer be undone.')
  const a = JSON.parse(row.undo) as Action
  await call(a.method, a.args)
  db.prepare("UPDATE actions SET undo = NULL, result = 'undone' WHERE id = ?").run(id)
}

// ---- autopilot: one checkup a day inside the quiet hours, or as soon as possible when a day was missed

let retryAt = 0
everyPoll(async () => {
  const a = autopilot()
  if (!a.on || !session.router || session.snapshot?.error || busy || Date.now() < retryAt) return
  const last = setting.get(`checked:${session.router.id}`, 0)
  const age = (Date.now() - last) / 3_600_000
  const h = new Date().getHours()
  const quiet = a.quietStart < a.quietEnd ? h >= a.quietStart && h < a.quietEnd : h >= a.quietStart || h < a.quietEnd
  if (!(quiet && age > 12) && age < 30) return
  retryAt = Date.now() + 3_600_000
  const r = await checkup()
  const failed = new Set((db.prepare("SELECT finding FROM actions WHERE router = ? AND at > ? AND result != 'applied'").all(session.router.id, Date.now() - 14 * 86_400_000) as { finding: string }[]).map((x) => x.finding))
  for (const f of r.findings) {
    // Rolled back or undone by the owner: leave it alone for two weeks.
    if (mayApply(f, a, new Date()) && !failed.has(f.id)) await apply(f.key, 'assistant').catch((e) => console.error('autopilot:', e.message))
  }
})
