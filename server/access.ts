import { atomic, db, logEvent, setting } from './db.ts'
import { macLabel, normMac, RouterError } from './drivers/types.ts'
import { notify } from './notify.ts'
import { later } from './os.ts'
import { everyPoll, ownMacs, selfMacs, session, wake } from './session.ts'

/**
 * Who is cut off, and why. A device is blocked while at least one reason holds, so a pause running out
 * never lifts a manual block, and a bedtime ending never lifts a pause.
 */
db.exec(`
  CREATE TABLE IF NOT EXISTS blocks (router TEXT NOT NULL, mac TEXT NOT NULL, reason TEXT NOT NULL, until INTEGER, PRIMARY KEY (router, mac, reason));
  CREATE TABLE IF NOT EXISTS schedules (id INTEGER PRIMARY KEY, router TEXT NOT NULL, mac TEXT NOT NULL, days TEXT NOT NULL, start INTEGER NOT NULL, stop INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
  -- Minutes online per day. extra is added on one day only.
  CREATE TABLE IF NOT EXISTS allowances (router TEXT NOT NULL, mac TEXT NOT NULL, minutes INTEGER NOT NULL, extra INTEGER NOT NULL DEFAULT 0, extra_day TEXT, PRIMARY KEY (router, mac));
  -- The owner let a device back in by hand: its schedule or allowance stays quiet until this time.
  CREATE TABLE IF NOT EXISTS passes (router TEXT NOT NULL, mac TEXT NOT NULL, reason TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (router, mac, reason));
  DROP TABLE IF EXISTS pauses;
`)
export type Reason = 'manual' | 'pause' | 'kick' | 'schedule' | 'allowance' | 'door' | 'everyone'
interface Block { mac: string; reason: Reason; until: number | null }
export interface Schedule { id: number; mac: string; days: string; start: number; stop: number; enabled: number }

export const blocksFor = (router: string) => db.prepare('SELECT mac, reason, until FROM blocks WHERE router = ?').all(router) as unknown as Block[]
export const schedules = (router: string) => db.prepare('SELECT id, mac, days, start, stop, enabled FROM schedules WHERE router = ?').all(router) as unknown as Schedule[]
/** The router itself is out of reach, so whatever comes next would fail too. */
const gone = (e: unknown) => ['unreachable', 'expired', 'session_busy'].includes((e as RouterError | undefined)?.code ?? '')
export const nameOf = (mac: string) => session.snapshot?.devices.find((d) => d.mac === mac)?.name || macLabel(mac)

/** `by` is the phone that asked, which must not cut itself off either. */
export function protect(mac: string, by?: string) {
  if (selfMacs().has(mac)) throw new RouterError('invalid', 'Bawaba runs on that device, so it will not cut it off.')
  if (mac === by) throw new RouterError('invalid', 'That is the phone in your hand. Do it from another device.')
}

export const dayOf = (at: Date) => `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`
export const midnightAfter = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime()
/** When the running schedule window closes. */
export function windowEnd(s: Pick<Schedule, 'start' | 'stop'>, at: Date): number {
  const m = at.getHours() * 60 + at.getMinutes()
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + (s.start >= s.stop && m >= s.start ? 1 : 0), 0, s.stop).getTime()
}

const save = (router: string, mac: string, rows: Block[]) => atomic(() => {
  db.prepare('DELETE FROM blocks WHERE router = ? AND mac = ?').run(router, mac)
  for (const b of rows) db.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?)').run(router, mac, b.reason, b.until)
})

/** Changes the router never confirmed, and when. A good reading that started later says whether they took. */
const unsure = new Map<string, number>()
/** When we last changed each device, so a reading from before that is not mistaken for news. */
const changed = new Map<string, number>()
/** Turned down before anything was written. After any other failure only the router knows whether the change took. */
const untouched = (e: RouterError) => ['limit_reached', 'unsupported', 'invalid'].includes(e.code) || (e.code === 'rejected' && Boolean(e.detail?.why))
/** Bawaba is on its way out of this router, so nothing new may be cut off: nobody would be left to lift it. */
let leaving = false
/** The timed changes below are running: nobody is waiting at the screen for this one. */
let onTheClock = false

/**
 * Give a device a new set of reasons to be off, on the router and in our record. The record is written first when cutting
 * off and last when letting in, so a crash or a lost answer can leave a reason too many, which expires or can be tapped
 * away, and never a device cut off with no reason left to lift.
 */
function change(mac: string, next: (now: Block[]) => Block[], always = false): Promise<void> {
  return session.turn(async () => {
    const { driver, router } = session.need()
    if (!driver.setBlocked) throw new RouterError('unsupported', 'This router cannot block devices.')
    let before = blocksFor(router.id).filter((b) => b.mac === mac)
    const after = next(before)
    if (!after.length && !before.length && !always) return
    if (leaving && after.some((b) => b.reason !== 'manual' && !before.some((x) => x.reason === b.reason))) throw new RouterError('expired', 'Bawaba is signing out of the router.')
    // Blocked on the router page, not by us: a pause ending must not undo that.
    if (after.length && !before.length && session.readAt > (changed.get(mac) ?? 0) && session.snapshot?.devices.some((d) => d.mac === mac && d.blocked)) {
      before = [{ mac, reason: 'manual', until: null }]
      after.unshift(...before.filter((b) => !after.some((a) => a.reason === b.reason)))
    }
    if (after.length) save(router.id, mac, after)
    try {
      await driver.setBlocked(mac, after.length > 0, nameOf(mac))
    } catch (e) {
      changed.set(mac, performance.now())
      if (untouched(e as RouterError)) save(router.id, mac, before)
      else unsure.set(mac, performance.now())
      throw e
    }
    if (!after.length) save(router.id, mac, [])
    changed.set(mac, performance.now())
    unsure.delete(mac)
  }).then(wake, (e) => {
    // A change the clock asked for is tried again at the next look. Waking now would ask a router that refuses it without a pause.
    if (!onTheClock) wake()
    throw e
  })
}

const setReason = (mac: string, reason: Reason, on: boolean, until: number | null = null) =>
  change(mac, (now) => [...now.filter((b) => b.reason !== reason), ...(on ? [{ mac, reason, until }] : [])])

export async function block(rawMac: string, on: boolean, by?: string) {
  const mac = normMac(rawMac)
  if (on) {
    protect(mac, by)
    await setReason(mac, 'manual', true)
  } else {
    // Unblocking by hand means "let it back in now", whatever the reason was.
    const id = session.need().router.id, now = new Date()
    const held = blocksFor(id).some((b) => b.mac === mac && b.reason === 'allowance')
    await change(mac, () => [], true)
    const pass = db.prepare('INSERT INTO passes VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET until = excluded.until')
    const running = schedules(id).filter((s) => s.mac === mac && s.enabled && inWindow(s, now))
    if (running.length) pass.run(id, mac, 'schedule', Math.max(...running.map((s) => windowEnd(s, now))))
    if (held) pass.run(id, mac, 'allowance', midnightAfter(now))
    db.prepare('UPDATE devices SET seen_ack = 1 WHERE router = ? AND mac = ?').run(id, mac)
  }
  logEvent(session.router!.id, on ? 'blocked' : 'unblocked', { mac, name: nameOf(mac) })
}

async function cutFor(rawMac: string, reason: 'pause' | 'kick', minutes: number, by?: string) {
  const mac = normMac(rawMac)
  protect(mac, by)
  await setReason(mac, reason, true, Date.now() + minutes * 60_000)
  later(wake, minutes * 60_000 + 500)
  logEvent(session.router!.id, reason === 'kick' ? 'kicked' : 'paused', { mac, name: nameOf(mac), minutes })
}
export const pause = (mac: string, minutes: number, by?: string) => cutFor(mac, 'pause', minutes, by)
/** Off the network for a minute. After that it may join again, with the right password. */
export const kick = (mac: string, by?: string) => cutFor(mac, 'kick', 1, by)

// ---- time per day

interface Allowance { mac: string; minutes: number; extra: number; extra_day: string | null }
export const allowances = (router: string) => db.prepare('SELECT mac, minutes, extra, extra_day FROM allowances WHERE router = ?').all(router) as unknown as Allowance[]
export function minutesToday(router: string, mac: string, now = new Date()): number {
  const from = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 3_600_000)
  return Math.floor((db.prepare('SELECT coalesce(sum(online_sec), 0) AS s FROM usage WHERE router = ? AND mac = ? AND hour >= ?').get(router, mac, from) as { s: number }).s / 60)
}
export const allowedToday = (a: Allowance, now: Date) => a.minutes + (a.extra_day === dayOf(now) ? a.extra : 0)

export async function setAllowance(rawMac: string, minutes: number, by?: string) {
  const mac = normMac(rawMac), { router } = session.need()
  protect(mac, by)
  db.prepare("DELETE FROM passes WHERE router = ? AND mac = ? AND reason = 'allowance'").run(router.id, mac)
  if (minutes) db.prepare('INSERT INTO allowances (router, mac, minutes) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET minutes = excluded.minutes').run(router.id, mac, minutes)
  else db.prepare('DELETE FROM allowances WHERE router = ? AND mac = ?').run(router.id, mac)
  logEvent(router.id, 'allowance', { mac, name: nameOf(mac), minutes })
  wake()
}
export function extraTime(rawMac: string, minutes: number) {
  const mac = normMac(rawMac), { router } = session.need(), today = dayOf(new Date())
  const a = allowances(router.id).find((x) => x.mac === mac)
  if (!a) throw new RouterError('invalid', 'This device has no daily time.')
  // Counted from now, so 30 more minutes means 30 even when the device is already over.
  const over = Math.max(0, minutesToday(router.id, mac) - allowedToday(a, new Date()))
  db.prepare('UPDATE allowances SET extra = ?, extra_day = ? WHERE router = ? AND mac = ?').run((a.extra_day === today ? a.extra : 0) + over + minutes, today, router.id, mac)
  logEvent(router.id, 'extra_time', { mac, name: nameOf(mac), minutes })
  wake()
}

// ---- the door: newcomers wait until the owner says yes

export const door = (router: string) => setting.get<'open' | 'ask'>(`door:${router}`, 'open')
export async function setDoor(mode: 'open' | 'ask') {
  const { router } = session.need()
  // Whoever is already home stays home.
  db.prepare('UPDATE devices SET seen_ack = 1 WHERE router = ?').run(router.id)
  setting.set(`door:${router.id}`, mode)
  if (mode === 'open') for (const b of blocksFor(router.id).filter((b) => b.reason === 'door')) await setReason(b.mac, 'door', false)
  logEvent(router.id, 'door', { mode })
  wake()
}
export async function letIn(macs: string[]) {
  const { router } = session.need()
  for (const mac of macs) {
    db.prepare('UPDATE devices SET seen_ack = 1 WHERE router = ? AND mac = ?').run(router.id, mac)
    if (blocksFor(router.id).some((b) => b.mac === mac && b.reason === 'door')) { await setReason(mac, 'door', false); logEvent(router.id, 'let_in', { mac, name: nameOf(mac) }) }
  }
  wake()
}

// ---- first in line: everyone else is slowed down for a while

export interface Priority { mac: string; mbps: number; until: number; before: Record<string, { downMbps?: number; upMbps?: number }> }
export const priority = (router: string) => setting.get<Priority | null>(`priority:${router}`, null)
export async function setPriority(rawMac: string | null, mbps = 0, minutes = 0) {
  const { router, driver } = session.need()
  if (!driver.setLimit) throw new RouterError('unsupported', 'This router cannot limit speed.')
  // Without a good reading we would not know which limits to put back afterwards.
  if (rawMac && session.snapshot?.error) throw new RouterError('unreachable', 'Bawaba has no contact with the router right now.')
  await session.turn(async () => {
    await endPriority()
    if (!rawMac) return
    if (leaving) throw new RouterError('expired', 'Bawaba is signing out of the router.')
    const mac = normMac(rawMac)
    setting.set(`priority:${router.id}`, { mac, mbps, until: Date.now() + minutes * 60_000, before: {} } satisfies Priority)
    try {
      await slowTheRest()
    } catch (e) {
      await endPriority().catch(() => {}) // what stays behind is put back on the next good reading
      throw e
    }
    logEvent(router.id, 'priority_on', { mac, name: nameOf(mac), minutes })
  }).finally(wake)
}
/** Give everyone their own limits back. Call it inside a turn. */
async function endPriority() {
  const { router, driver } = session.need()
  const old = priority(router.id)
  if (!old) return
  old.until = 0 // whatever happens next, this is over
  setting.set(`priority:${router.id}`, old)
  let failed: unknown
  for (const mac of Object.keys(old.before)) {
    try {
      await driver.setLimit!(mac, old.before[mac]!)
    } catch (e) {
      failed ??= e
      if (gone(e)) break // no point in asking for the others, they are put back on the next good reading
      continue // one refusal must not keep everyone else slow
    }
    delete old.before[mac]
    setting.set(`priority:${router.id}`, old)
  }
  if (failed) throw failed
  setting.set(`priority:${router.id}`, null)
  logEvent(router.id, 'priority_off', { mac: old.mac, name: nameOf(old.mac) })
}
/** Also catches a device that joins while the priority runs. This Mac is left alone so its measurements stay true. Call it inside a turn. */
async function slowTheRest() {
  const { router, driver } = session.need()
  const p = priority(router.id)
  if (!p) return
  for (const d of session.snapshot?.devices ?? []) {
    if (!d.online || d.isSelf || d.mac === p.mac || p.before[d.mac]) continue
    // Saved before the change, so a crash halfway still knows what to put back.
    p.before[d.mac] = { ...(d.limitDownMbps ? { downMbps: d.limitDownMbps } : {}), ...(d.limitUpMbps ? { upMbps: d.limitUpMbps } : {}) }
    setting.set(`priority:${router.id}`, p)
    await driver.setLimit!(d.mac, { downMbps: Math.min(p.mbps, d.limitDownMbps ?? p.mbps), upMbps: d.limitUpMbps })
  }
}

export async function cutEveryone(on: boolean) {
  const { router, driver } = session.need()
  const devices = session.snapshot?.devices ?? []
  const self = devices.find((d) => d.isSelf && d.online)
  if (on && !self) throw new RouterError('invalid', "Bawaba can't find its own device in the router's list, so cutting everyone could cut you off too.")
  const own = ownMacs()
  const restore = async () => { for (const b of blocksFor(router.id).filter((b) => b.reason === 'everyone')) await setReason(b.mac, 'everyone', false) }
  // Set before the first cut and cleared after the last restore, so the way back is on screen the whole time.
  if (on) setting.set(`lockdown:${router.id}`, true)
  if (driver.setLockdown) {
    await session.turn(() => driver.setLockdown!(on, self?.mac ?? ''))
  } else if (on) {
    try {
      for (const d of devices.filter((d) => d.online && !own.has(d.mac) && !d.blocked)) await setReason(d.mac, 'everyone', true)
    } catch (e) {
      await restore()
      setting.set(`lockdown:${router.id}`, false)
      throw e
    }
  } else {
    await restore()
  }
  if (!on) setting.set(`lockdown:${router.id}`, false)
  logEvent(router.id, on ? 'everyone_cut' : 'everyone_restored', {})
  wake()
}

/**
 * Before Bawaba stops watching this router: undo whatever only Bawaba would have ended, then go. A block set by hand stays.
 * `go` hears what could not be undone. Its record is kept, so signing in again finishes the job.
 */
export async function leave<T>(go: (left: { mac: string; name: string }[], why: unknown) => Promise<T>, which: (reason: Reason) => boolean = (r) => r !== 'manual', maxMs = Infinity): Promise<T> {
  leaving = true
  try {
    let why: unknown
    const left = new Map<string, string>()
    if (session.driver && session.router && !session.snapshot?.error) {
      const id = session.router.id, began = performance.now()
      const todo = blocksFor(id).filter((b) => which(b.reason))
      for (const b of todo) {
        const name = nameOf(b.mac)
        if (gone(why) || performance.now() - began > maxMs) { left.set(b.mac, name); continue }
        await setReason(b.mac, b.reason, false).catch((e) => { why ??= e; left.set(b.mac, name) })
      }
      if (which('everyone') && !session.driver?.setLockdown && !left.size) setting.set(`lockdown:${id}`, false)
      if (priority(id) && !gone(why) && performance.now() - began <= maxMs) await session.turn(endPriority).catch((e) => { why ??= e })
      for (const mac of Object.keys(priority(id)?.before ?? {})) left.set(mac, nameOf(mac))
    }
    return await go([...left].map(([mac, name]) => ({ mac, name })), why)
  } finally {
    leaving = false
  }
}
session.beforeLeaving = (go) => leave(go)

/** Things with an end time. */
export const timed = (r: Reason) => r === 'pause' || r === 'kick'

/** Is `at` inside the window? Windows may cross midnight; the day is the one the window starts on. */
export function inWindow(s: Pick<Schedule, 'days' | 'start' | 'stop'>, at: Date): boolean {
  const m = at.getHours() * 60 + at.getMinutes()
  const today = String(at.getDay()), yesterday = String((at.getDay() + 6) % 7)
  if (s.start < s.stop) return s.days.includes(today) && m >= s.start && m < s.stop
  return (s.days.includes(today) && m >= s.start) || (s.days.includes(yesterday) && m < s.stop)
}

/** The next moment something here has to happen on time. A phone sleeps in between, so it must know when to wake up. */
export function nextChange(router: string, now: Date, devices: { mac: string; online: boolean; allowance: { minutes: number; used: number } | null }[]): number | null {
  const at: number[] = blocksFor(router).flatMap((b) => b.until ?? [])
  const p = priority(router)
  if (p) at.push(p.until)
  for (const x of db.prepare('SELECT until FROM passes WHERE router = ?').all(router) as { until: number }[]) at.push(x.until)
  for (const s of schedules(router)) {
    if (s.enabled) for (let d = -1; d <= 7; d++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d)
      if (!s.days.includes(String(day.getDay()))) continue
      const edge = (minutes: number, later = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + later, 0, minutes).getTime()
      at.push(...[edge(s.start), edge(s.stop, s.start < s.stop ? 0 : 1)].filter((t) => t > now.getTime()))
    }
  }
  const held = new Set(blocksFor(router).filter((b) => b.reason === 'allowance').map((b) => b.mac))
  if (held.size) at.push(midnightAfter(now))
  for (const d of devices) if (d.online && d.allowance && !held.has(d.mac)) at.push(now.getTime() + Math.max(0, d.allowance.minutes - d.allowance.used) * 60_000)
  const next = at.filter((t) => t > now.getTime())
  return next.length ? Math.min(...next) : null
}

/** Who should be off right now because of a clock, given what the owner already waved through. */
export function dueNow(router: string, now: Date): { schedule: Set<string>; allowance: Set<string> } {
  const waved = new Set((db.prepare('SELECT mac, reason FROM passes WHERE router = ? AND until > ?').all(router, now.getTime()) as { mac: string; reason: string }[]).map((p) => p.reason + p.mac))
  const own = selfMacs()
  const ok = (reason: string, mac: string) => !own.has(mac) && !waved.has(reason + mac)
  return {
    schedule: new Set(schedules(router).filter((s) => s.enabled && inWindow(s, now) && ok('schedule', s.mac)).map((s) => s.mac)),
    allowance: new Set(allowances(router).filter((a) => ok('allowance', a.mac) && minutesToday(router, a.mac, now) >= allowedToday(a, now)).map((a) => a.mac)),
  }
}

everyPoll(async () => {
  if (!session.driver || !session.router || session.snapshot?.error) return
  const id = session.router.id
  const now = Date.now()
  /** One refused change must not stop the rest. With the router gone there is no point in going on. */
  const each = async (what: string, f: () => Promise<unknown>) => {
    onTheClock = true
    try { await f() } catch (e) {
      if (gone(e)) throw e
      console.error(`${what}:`, (e as Error).message)
    } finally { onTheClock = false }
  }
  for (const [mac, at] of unsure) {
    if (session.readAt <= at) continue
    unsure.delete(mac)
    // The router says it is not blocked, so no reason holds. What is still due is applied again below. A change that got
    // halfway may have left a rule behind a filter that is off, so it is taken off the list too.
    if (!session.snapshot?.devices.some((d) => d.mac === mac && d.blocked)) await each('block', () => change(mac, () => [], true))
  }
  const p = priority(id)
  if (p) await each('priority', () => session.turn(p.until <= now ? endPriority : slowTheRest))
  if (!session.driver?.setBlocked) return
  for (const b of blocksFor(id)) {
    if (b.until === null || b.until > now) continue
    await each('pause', async () => {
      await setReason(b.mac, b.reason, false)
      if (b.reason !== 'pause') return
      logEvent(id, 'pause_ended', { mac: b.mac, name: nameOf(b.mac) })
      notify('back', { name: nameOf(b.mac) }, 'devices')
    })
  }
  db.prepare('DELETE FROM passes WHERE until <= ?').run(now)
  const due = dueNow(id, new Date(now))
  for (const reason of ['schedule', 'allowance'] as const) {
    const held = new Set(blocksFor(id).filter((b) => b.reason === reason).map((b) => b.mac))
    for (const mac of due[reason]) if (!held.has(mac)) await each(reason, async () => {
      await setReason(mac, reason, true)
      logEvent(id, `${reason}_on`, { mac, name: nameOf(mac) })
      if (reason === 'allowance') notify('allowance', { name: nameOf(mac) }, 'devices')
    })
    for (const mac of held) if (!due[reason].has(mac)) await each(reason, async () => { await setReason(mac, reason, false); logEvent(id, `${reason}_off`, { mac, name: nameOf(mac) }) })
  }
  if (door(id) === 'ask') {
    const own = ownMacs(), held = new Set(blocksFor(id).map((b) => b.mac))
    for (const d of session.snapshot?.devices ?? []) if (d.isNew && d.online && !own.has(d.mac) && !held.has(d.mac)) await each('door', async () => {
      await setReason(d.mac, 'door', true)
      logEvent(id, 'door_held', { mac: d.mac, name: nameOf(d.mac) })
      notify('door', { name: nameOf(d.mac) }, 'devices')
    })
  }
})
// Without this a pause that was set before a restart, or a bedtime, waits for the next look: up to a minute late.
everyPoll(async () => session.router && nextChange(session.router.id, new Date(), session.snapshot?.devices ?? []))
