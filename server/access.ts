import { db, logEvent, setting } from './db.ts'
import { normMac, RouterError } from './drivers/types.ts'
import { notify } from './notify.ts'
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
const nameOf = (mac: string) => session.snapshot?.devices.find((d) => d.mac === mac)?.name || mac

/** `by` is the phone that asked, which must not cut itself off either. */
export function protect(mac: string, by?: string) {
  if (selfMacs().has(mac)) throw new RouterError('invalid', 'That is this Mac. Bawaba will not cut off the machine it runs on.')
  if (mac === by) throw new RouterError('invalid', 'That is the phone in your hand. Do it from the Mac.')
}

export const dayOf = (at: Date) => `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`
export const midnightAfter = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime()
/** When the running schedule window closes. */
export function windowEnd(s: Pick<Schedule, 'start' | 'stop'>, at: Date): number {
  const m = at.getHours() * 60 + at.getMinutes()
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + (s.start >= s.stop && m >= s.start ? 1 : 0), 0, s.stop).getTime()
}

async function apply(mac: string) {
  const { driver, router } = session.need()
  if (!driver.setBlocked) throw new RouterError('unsupported', 'This router cannot block devices.')
  const want = blocksFor(router.id).some((b) => b.mac === mac)
  await driver.setBlocked(mac, want, nameOf(mac))
  wake()
}

async function setReason(mac: string, reason: Reason, on: boolean, until: number | null = null) {
  const { router } = session.need()
  const before = blocksFor(router.id).filter((b) => b.mac === mac)
  if (on) db.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET until = excluded.until').run(router.id, mac, reason, until)
  else db.prepare('DELETE FROM blocks WHERE router = ? AND mac = ? AND reason = ?').run(router.id, mac, reason)
  try {
    await apply(mac)
  } catch (e) {
    // Keep our record equal to the router's state.
    db.prepare('DELETE FROM blocks WHERE router = ? AND mac = ?').run(router.id, mac)
    for (const b of before) db.prepare('INSERT INTO blocks VALUES (?, ?, ?, ?)').run(router.id, mac, b.reason, b.until)
    throw e
  }
}

export async function block(rawMac: string, on: boolean, by?: string) {
  const mac = normMac(rawMac)
  if (on) protect(mac, by)
  // Unblocking by hand means "let it back in now", whatever the reason was.
  else {
    const id = session.need().router.id, now = new Date()
    const pass = db.prepare('INSERT INTO passes VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET until = excluded.until')
    const running = schedules(id).filter((s) => s.mac === mac && s.enabled && inWindow(s, now))
    if (running.length) pass.run(id, mac, 'schedule', Math.max(...running.map((s) => windowEnd(s, now))))
    if (blocksFor(id).some((b) => b.mac === mac && b.reason === 'allowance')) pass.run(id, mac, 'allowance', midnightAfter(now))
    db.prepare("DELETE FROM blocks WHERE router = ? AND mac = ? AND reason != 'manual'").run(id, mac)
    db.prepare('UPDATE devices SET seen_ack = 1 WHERE router = ? AND mac = ?').run(id, mac)
  }
  await setReason(mac, 'manual', on)
  logEvent(session.router!.id, on ? 'blocked' : 'unblocked', { mac, name: nameOf(mac) })
}

async function cutFor(rawMac: string, reason: 'pause' | 'kick', minutes: number, by?: string) {
  const mac = normMac(rawMac)
  protect(mac, by)
  await setReason(mac, reason, true, Date.now() + minutes * 60_000)
  setTimeout(wake, minutes * 60_000 + 500).unref()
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
  const old = priority(router.id)
  if (old) {
    for (const [mac, limit] of Object.entries(old.before)) await driver.setLimit(mac, limit)
    setting.set(`priority:${router.id}`, null)
    logEvent(router.id, 'priority_off', { mac: old.mac, name: nameOf(old.mac) })
  }
  if (rawMac) {
    const mac = normMac(rawMac)
    setting.set(`priority:${router.id}`, { mac, mbps, until: Date.now() + minutes * 60_000, before: {} } satisfies Priority)
    logEvent(router.id, 'priority_on', { mac, name: nameOf(mac), minutes })
    await slowTheRest()
  }
  wake()
}
/** Also catches a device that joins while the priority runs. This Mac is left alone so its measurements stay true. */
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
  if (on && !self) throw new RouterError('invalid', "This Mac isn't in the router's device list, so cutting everyone could cut you off too.")
  const own = ownMacs()
  if (driver.setLockdown) {
    await driver.setLockdown(on, self?.mac ?? '')
  } else if (on) {
    for (const d of devices.filter((d) => d.online && !own.has(d.mac) && !d.blocked)) await setReason(d.mac, 'everyone', true)
  } else {
    for (const b of blocksFor(router.id).filter((b) => b.reason === 'everyone')) await setReason(b.mac, 'everyone', false)
  }
  setting.set(`lockdown:${router.id}`, on)
  logEvent(router.id, on ? 'everyone_cut' : 'everyone_restored', {})
  wake()
}

/** Is `at` inside the window? Windows may cross midnight; the day is the one the window starts on. */
export function inWindow(s: Pick<Schedule, 'days' | 'start' | 'stop'>, at: Date): boolean {
  const m = at.getHours() * 60 + at.getMinutes()
  const today = String(at.getDay()), yesterday = String((at.getDay() + 6) % 7)
  if (s.start < s.stop) return s.days.includes(today) && m >= s.start && m < s.stop
  return (s.days.includes(today) && m >= s.start) || (s.days.includes(yesterday) && m < s.stop)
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
  const p = priority(id)
  if (p && p.until <= now) await setPriority(null)
  else if (p) await slowTheRest()
  if (!session.driver.setBlocked) return
  for (const b of blocksFor(id)) {
    if (b.until === null || b.until > now) continue
    await setReason(b.mac, b.reason, false)
    if (b.reason !== 'pause') continue
    logEvent(id, 'pause_ended', { mac: b.mac, name: nameOf(b.mac) })
    notify('back', { name: nameOf(b.mac) }, 'devices')
  }
  db.prepare('DELETE FROM passes WHERE until <= ?').run(now)
  const due = dueNow(id, new Date(now))
  for (const reason of ['schedule', 'allowance'] as const) {
    const held = new Set(blocksFor(id).filter((b) => b.reason === reason).map((b) => b.mac))
    for (const mac of due[reason]) if (!held.has(mac)) {
      await setReason(mac, reason, true)
      logEvent(id, `${reason}_on`, { mac, name: nameOf(mac) })
      if (reason === 'allowance') notify('allowance', { name: nameOf(mac) }, 'devices')
    }
    for (const mac of held) if (!due[reason].has(mac)) { await setReason(mac, reason, false); logEvent(id, `${reason}_off`, { mac, name: nameOf(mac) }) }
  }
  if (door(id) === 'ask') {
    const own = ownMacs(), held = new Set(blocksFor(id).map((b) => b.mac))
    for (const d of session.snapshot?.devices ?? []) if (d.isNew && d.online && !own.has(d.mac) && !held.has(d.mac)) {
      await setReason(d.mac, 'door', true)
      logEvent(id, 'door_held', { mac: d.mac, name: nameOf(d.mac) })
      notify('door', { name: nameOf(d.mac) }, 'devices')
    }
  }
})
