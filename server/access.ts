import { db, logEvent, setting } from './db.ts'
import { normMac, RouterError } from './drivers/types.ts'
import { everyPoll, notify, selfMacs, session, wake } from './session.ts'

/**
 * Who is cut off, and why. A device is blocked while at least one reason holds, so a pause running out
 * never lifts a manual block, and a bedtime ending never lifts a pause.
 */
db.exec(`
  CREATE TABLE IF NOT EXISTS blocks (router TEXT NOT NULL, mac TEXT NOT NULL, reason TEXT NOT NULL, until INTEGER, PRIMARY KEY (router, mac, reason));
  CREATE TABLE IF NOT EXISTS schedules (id INTEGER PRIMARY KEY, router TEXT NOT NULL, mac TEXT NOT NULL, days TEXT NOT NULL, start INTEGER NOT NULL, stop INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
  DROP TABLE IF EXISTS pauses;
`)
type Reason = 'manual' | 'pause' | 'schedule' | 'everyone'
interface Block { mac: string; reason: Reason; until: number | null }
export interface Schedule { id: number; mac: string; days: string; start: number; stop: number; enabled: number }

export const blocksFor = (router: string) => db.prepare('SELECT mac, reason, until FROM blocks WHERE router = ?').all(router) as unknown as Block[]
export const schedules = (router: string) => db.prepare('SELECT id, mac, days, start, stop, enabled FROM schedules WHERE router = ?').all(router) as unknown as Schedule[]
const nameOf = (mac: string) => session.snapshot?.devices.find((d) => d.mac === mac)?.name || mac

export function protect(mac: string) {
  if (selfMacs().has(mac)) throw new RouterError('invalid', 'That is this Mac. Bawaba will not cut off the machine it runs on.')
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

export async function block(rawMac: string, on: boolean) {
  const mac = normMac(rawMac)
  if (on) protect(mac)
  // Unblocking by hand means "let it back in now", whatever the reason was.
  else db.prepare("DELETE FROM blocks WHERE router = ? AND mac = ? AND reason != 'manual'").run(session.need().router.id, mac)
  await setReason(mac, 'manual', on)
  logEvent(session.router!.id, on ? 'blocked' : 'unblocked', { mac, name: nameOf(mac) })
}

export async function pause(rawMac: string, minutes: number) {
  const mac = normMac(rawMac)
  protect(mac)
  const until = Date.now() + minutes * 60_000
  await setReason(mac, 'pause', true, until)
  setTimeout(wake, minutes * 60_000 + 500).unref()
  logEvent(session.router!.id, 'paused', { mac, name: nameOf(mac), minutes })
}

export async function cutEveryone(on: boolean) {
  const { router, driver } = session.need()
  const devices = session.snapshot?.devices ?? []
  const self = devices.find((d) => d.isSelf && d.online)
  if (on && !self) throw new RouterError('invalid', "This Mac isn't in the router's device list, so cutting everyone could cut you off too.")
  if (driver.setLockdown) {
    await driver.setLockdown(on, self?.mac ?? '')
  } else if (on) {
    for (const d of devices.filter((d) => d.online && !d.isSelf && !d.blocked)) await setReason(d.mac, 'everyone', true)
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

everyPoll(async () => {
  if (!session.driver?.setBlocked || !session.router || session.snapshot?.error) return
  const id = session.router.id
  const now = Date.now()
  for (const b of blocksFor(id)) {
    if (b.reason === 'pause' && b.until !== null && b.until <= now) {
      await setReason(b.mac, 'pause', false)
      logEvent(id, 'pause_ended', { mac: b.mac, name: nameOf(b.mac) })
      notify('Bawaba', `${nameOf(b.mac)} is back online`)
    }
  }
  const held = new Set(blocksFor(id).filter((b) => b.reason === 'schedule').map((b) => b.mac))
  const due = new Set(schedules(id).filter((s) => s.enabled && inWindow(s, new Date(now))).map((s) => s.mac))
  for (const mac of due) if (!held.has(mac) && !selfMacs().has(mac)) { await setReason(mac, 'schedule', true); logEvent(id, 'schedule_on', { mac, name: nameOf(mac) }) }
  for (const mac of held) if (!due.has(mac)) { await setReason(mac, 'schedule', false); logEvent(id, 'schedule_off', { mac, name: nameOf(mac) }) }
})
