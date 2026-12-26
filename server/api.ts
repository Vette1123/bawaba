import { autopilot, apply, benchmarkDns, checkup, dismiss, dnsFilters, history, lastReport, lastRun, undo } from './assistant.ts'
import { block, cutEveryone, extraTime, kick, leave, letIn, nameOf, pause, protect, schedules, setAllowance, setDoor, setPriority } from './access.ts'
import { appLock } from './applock.ts'
import { bad, bool, call, int, privateIp, str, text, validIps, type Args } from './calls.ts'
import { db, logEvent, saveRun, setting } from './db.ts'
import { families, identify } from './drivers/registry.ts'
import { normMac, RouterError } from './drivers/types.ts'
import { healthHistory } from './health.ts'
import { provider } from './isp.ts'
import { hasLogin, loadLogin } from './keychain.ts'
import type { Caller } from './phone.ts'
import { shareReport } from './report.ts'
import { auto } from './autosign.ts'
import { appRoot, authenticate } from './os.ts'
import { FILTERS } from './dns-filters.ts'
import { emit, gatewayIp, hardwarePin, otherEntry, refused, runJobs, savedRouters, session, unsupported } from './session.ts'
import { lookup, PRESETS, type DnsResult } from './tools/dns.ts'
import { findMtu, ping, publicIp, quickCheck, quality, rateChannels, traceroute, wake, wifiScan, wifiSignal } from './tools/net.ts'
import { speedTest, type SpeedResult } from './tools/speed.ts'

/** `who` is empty on the Mac itself. */
type Handler = (a: Args, who: Caller) => unknown
const host = (v: unknown) => {
  const h = text(v, 'Address', 253).replace(/^https?:\/\//, '').split('/')[0]!
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(h) ? h : bad('Enter a site or an IP address.')
}
const mac = (a: Args) => normMac(text(a.mac, 'Device'))
const id = () => session.need().router.id
const logSchedule = (what: 'add' | 'remove' | 'enable' | 'disable', m: string) => logEvent(id(), `schedule_${what}`, { mac: m, name: nameOf(m) })
const target = async () => session.router?.host ?? (await gatewayIp()) ?? bad('No router found on this network.')
let speeding: Promise<SpeedResult> | null = null

/** The saved routers as the app shows them: which one this Mac is on, and which have a password waiting. */
async function routers(gateway: string | null) {
  // A phone can need over a second to recognise the router. The first screen does not wait: until then the address decides.
  const pin = gateway && (await Promise.race([hardwarePin(gateway), new Promise<undefined>((r) => { setTimeout(r, 60) })]))
  const mac = pin === undefined ? pin : pin?.slice(4) || null
  // A router kept twice is shown once, as the entry with its password. `watching` says that Bawaba is not using that password now.
  const all = savedRouters(), used = all.find((r) => r.id === session.router?.id)
  const watched = used?.family === 'any' ? (otherEntry(all, used) ?? used).id : null
  return Promise.all(all.filter((r) => r.family !== 'any' || !otherEntry(all, r)).map(async ({ pin: _pin, mac: own, ...r }) => ({
    ...r, watching: r.id === watched, here: r.host === gateway && (!own || mac === undefined || own === mac),
    saved: r.family === 'any' || (await hasLogin(r.id)), refused: refused(r.id), unsupported: unsupported(r.id), always: setting.get(`always:${r.id}`, false),
  })))
}

/** What the owner does to a router goes for both of its entries. */
const bothOf = (id: string) => {
  const all = savedRouters(), r = all.find((x) => x.id === id), other = r && otherEntry(all, r)
  return other ? [id, other.id] : [id]
}

export const api: Record<string, Handler> = {
  'GET /state': async (_, who) => { const gateway = await gatewayIp(), saved = await routers(gateway), near = saved.find((r) => r.here && r.saved && !r.refused); return {
    locked: !who.phone && appLock.locked, phone: who.phone ? { mac: who.mac ?? null } : null,
    ...(!who.phone && appLock.locked ? {} : {
      routers: saved, active: (saved.find((r) => r.watching) ?? session.router)?.id ?? null, auto: auto.status() ?? (near && auto.looking() ? { id: near.id, trying: true } : null), gateway,
      supported: families.map((f) => ({ id: f.id, models: f.models })),
      settings: { notifications: setting.get('notifications', true), appLock: setting.get('appLock', false), dnsFilters: dnsFilters(), autopilot: autopilot(), customDns: setting.get('customDns', []), onboarded: setting.get('onboarded', false), watch: setting.get('watch', true), isp: provider(), root: appRoot },
    }),
  } },
  'POST /unlock': () => appLock.unlock(),
  'POST /lock': () => appLock.lock(),

  // routers
  'POST /identify': (a) => identify(privateIp(a.host, 'Router address')),
  'POST /connect': async (a) => {
    const host = privateIp(a.host, 'Router address')
    const creds = a.watch === true ? null : { username: text(a.username, 'Username', 64), password: str(a.password, 'Password') }
    return session.connect(host, creds, a.remember !== false, { name: str(a.name ?? '', 'Name', 40).trim() })
  },
  'POST /connect-saved': (a) => session.connectSaved(text(a.id, 'Router'), a.again === true, a.sure === true),
  // Always signs out. `left` names whoever the router would not let go of. Their record stays, so Devices still shows it after the next sign-in.
  'POST /disconnect': () => leave(async (left) => { await session.disconnect(); session.signedOut = true; return { left: left.map((d) => d.name) } }),
  'POST /forget': async (a) => {
    const ids = bothOf(text(a.id, 'Router')), forget = async () => { for (const id of ids) await session.forget(id) }
    if (!ids.includes(session.router?.id ?? '')) return forget()
    // Forgetting deletes the record of who is cut off, so it waits until nobody is.
    return leave(async (left, why) => { if (left.length) throw why; session.signedOut = true; return forget() })
  },
  'POST /router/rename': (a) => { for (const id of bothOf(text(a.id, 'Router'))) session.rename(id, str(a.name, 'Name', 40).trim()); return { ok: true } },
  // The owner's word that a router which does not say who it is may have its saved password without asking.
  'POST /router/always': (a) => { const id = text(a.id, 'Router'); if (!savedRouters().some((r) => r.id === id)) bad('That router is not saved here.'); setting.set(`always:${id}`, a.on === true); return { ok: true } },
  // The owner's own login, to use on the router's page. Only on the Mac itself, and only after Touch ID.
  'POST /router/login': async (a, who) => {
    if (who.phone) throw new RouterError('invalid', 'Saved passwords are only shown on the Mac.')
    const r = savedRouters().find((x) => x.id === a.id) ?? bad('That router is not saved here.')
    if (!(await authenticate('show the password of a saved router'))) throw new RouterError('invalid', 'Not confirmed, so nothing was shown.')
    const login = (await loadLogin(r.id)) ?? bad('No password is saved for this router.')
    logEvent(r.id, 'login_shown')
    return { username: login.username, password: login.password }
  },
  'POST /trust': (a) => { db.prepare('UPDATE routers SET pin = NULL WHERE id = ?').run(text(a.id, 'Router')); return { ok: true } },
  'POST /refresh': () => session.poll().then(() => session.snapshot),
  'POST /call': (a) => call(text(a.method, 'Action'), (a.args ?? {}) as Args),

  // devices
  'POST /device/block': (a, who) => block(mac(a), bool(a.on, 'on'), who.mac),
  'POST /device/pause': (a, who) => pause(mac(a), int(a.minutes, 'Minutes', 1, 1440), who.mac),
  'POST /device/kick': (a, who) => kick(mac(a), who.mac),
  'POST /device/allowance': (a, who) => setAllowance(mac(a), int(a.minutes, 'Minutes', 0, 1440), who.mac),
  'POST /device/extra-time': (a) => extraTime(mac(a), int(a.minutes, 'Minutes', 5, 1440)),
  'POST /device/group': (a) => { db.prepare('UPDATE devices SET grp = ? WHERE router = ? AND mac = ?').run(str(a.group, 'Group', 30).trim() || null, id(), mac(a)); return session.poll() },
  'POST /device/priority': (a) => (a.mac ? setPriority(mac(a), int(a.mbps, 'Speed', 1, 1000), int(a.minutes, 'Minutes', 5, 1440)) : setPriority(null)),
  'POST /door': (a) => setDoor(a.mode === 'ask' || a.mode === 'open' ? a.mode : bad('Choose "ask" or "open".')),
  'POST /device/everyone': (a) => cutEveryone(bool(a.on, 'on')),
  'POST /device/rename': (a) => {
    const m = mac(a), name = str(a.name, 'Name', 40).trim(), was = nameOf(m)
    db.prepare('UPDATE devices SET name = ?, seen_ack = 1 WHERE router = ? AND mac = ?').run(name || null, id(), m)
    logEvent(id(), 'renamed', { mac: m, name, was })
    return session.poll()
  },
  'POST /device/seen': (a) => letIn(a.mac ? [mac(a)] : (session.snapshot?.devices ?? []).filter((d) => d.isNew).map((d) => d.mac)).then(() => session.poll()),
  'POST /device/wake': (a) => wake(mac(a), session.need().router.host.replace(/\.\d+$/, '.255')).then(() => ({ ok: true })),
  'GET /schedules': () => schedules(id()),
  'POST /schedule': (a, who) => {
    protect(mac(a), who.mac)
    const days = str(a.days, 'Days', 7)
    if (!/^[0-6]{1,7}$/.test(days)) bad('Pick at least one day.')
    db.prepare('INSERT INTO schedules (router, mac, days, start, stop) VALUES (?, ?, ?, ?, ?)').run(id(), mac(a), days, int(a.start, 'Start', 0, 1439), int(a.stop, 'End', 0, 1439))
    logSchedule('add', mac(a))
    return session.poll().then(runJobs)
  },
  'POST /schedule/toggle': (a) => {
    const on = bool(a.on, 'on')
    for (const s of db.prepare('UPDATE schedules SET enabled = ? WHERE id = ? AND router = ? RETURNING mac').all(on ? 1 : 0, int(a.id, 'Schedule', 1, 1e9), id())) logSchedule(on ? 'enable' : 'disable', String(s.mac))
    return session.poll().then(runJobs)
  },
  'POST /schedule/delete': (a) => {
    for (const s of db.prepare('DELETE FROM schedules WHERE id = ? AND router = ? RETURNING mac').all(int(a.id, 'Schedule', 1, 1e9), id())) logSchedule('remove', String(s.mac))
    return session.poll().then(runJobs)
  },

  // history
  'GET /usage': (a) => {
    const days = Math.min(Math.max(Number(a.days) || 7, 1), 60)
    const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - days + 1)
    const m = a.mac ? mac(a) : ''
    const rows = db.prepare('SELECT hour, rx, tx, online_sec FROM usage WHERE router = ? AND mac = ? AND hour >= ? ORDER BY hour').all(id(), m, Math.floor(from.getTime() / 3_600_000))
    return { from: from.getTime(), days, rows }
  },
  'GET /usage/devices': (a) => {
    const days = Math.min(Math.max(Number(a.days) || 7, 1), 60)
    return db.prepare(`SELECT u.mac, coalesce(d.name, nullif(d.hostname, ''), '') AS name, sum(u.rx) AS rx, sum(u.tx) AS tx, sum(u.online_sec) AS online_sec
      FROM usage u LEFT JOIN devices d ON d.router = u.router AND d.mac = u.mac WHERE u.router = ? AND u.mac != '' AND (? = 'any' OR u.mac NOT LIKE '02:00:%') AND u.hour >= ? GROUP BY u.mac ORDER BY rx + tx DESC, online_sec DESC LIMIT 100`)
      .all(id(), session.router!.family, Math.floor(Date.now() / 3_600_000) - days * 24)
  },
  'GET /health': (a) => healthHistory(Math.min(Math.max(Number(a.hours) || 24, 1), 720)),
  'GET /events': (a) => (db.prepare('SELECT * FROM events WHERE router IS ? ORDER BY id DESC LIMIT ?').all(session.router?.id ?? null, Math.min(Number(a.limit) || 300, 1000)) as { data: string }[]).map((e) => ({ ...e, data: JSON.parse(e.data) })),
  'POST /events/clear': () => { db.prepare('DELETE FROM events WHERE router IS ?').run(session.router?.id ?? null); return { ok: true } },

  // assistant
  'GET /assistant': () => ({ report: lastReport(), history: session.router ? history(session.router.id) : [], autopilot: autopilot() }),
  'POST /assistant/check': () => checkup(),
  'POST /assistant/apply': (a) => apply(text(a.key, 'Recommendation', 400), 'user'),
  'POST /assistant/undo': (a) => undo(int(a.id, 'Change', 1, 1e9)),
  'POST /assistant/dismiss': (a) => dismiss(text(a.key, 'Recommendation', 400), a.on !== false),
  'POST /settings': (a) => {
    if (a.dnsFilters !== undefined) setting.set('dnsFilters', Array.isArray(a.dnsFilters) && a.dnsFilters.every((f) => FILTERS.includes(f)) ? FILTERS.filter((f) => (a.dnsFilters as string[]).includes(f)) : bad('Unknown DNS filter.'))
    if (a.notifications !== undefined) setting.set('notifications', bool(a.notifications, 'notifications'))
    if (a.lang !== undefined) setting.set('lang', a.lang === 'ar' ? 'ar' : 'en')
    if (a.watch !== undefined) setting.set('watch', bool(a.watch, 'watch'))
    if (a.onboarded !== undefined) setting.set('onboarded', bool(a.onboarded, 'onboarded'))
    if (a.autopilot !== undefined) {
      const p = a.autopilot as Args
      const next = autopilot()
      for (const k of ['on', 'dns', 'wifi', 'security', 'restart'] as const) if (p[k] !== undefined) next[k] = bool(p[k], k)
      for (const k of ['quietStart', 'quietEnd'] as const) if (p[k] !== undefined) next[k] = int(p[k], 'Hour', 0, 23)
      if (next.quietStart === next.quietEnd) bad('Quiet hours need a start and a different end.')
      setting.set('autopilot', next)
    }
    if (a.customDns !== undefined) {
      if (!Array.isArray(a.customDns) || a.customDns.length > 10) bad('Keep up to 10 custom DNS servers.')
      setting.set('customDns', (a.customDns as Args[]).map((c) => ({ name: text(c.name, 'Name', 40), ips: validIps(c.ips) })))
    }
    return { ok: true }
  },
  'POST /settings/app-lock': (a) => appLock.enable(bool(a.on, 'on')),

  'GET /report': () => ({ text: shareReport() }),

  // tools
  'GET /dns': () => ({ presets: PRESETS, last: lastRun<DnsResult[]>('dns') }),
  'POST /dns/test': () => benchmarkDns((result, done, total) => emit('dns', { result, done, total })),
  'POST /tools/lookup': (a) => lookup(host(a.host), a.server ? validIps([a.server])[0] : undefined),
  'POST /tools/check': async () => quickCheck(await target()),
  'POST /tools/ping': (a) => ping(host(a.host), 10),
  'POST /tools/trace': (a) => traceroute(host(a.host)),
  'POST /tools/mtu': () => findMtu(),
  'GET /tools/public-ip': () => publicIp(),
  'GET /tools/signal': async (_, who) => {
    if (!who.mac) return wifiSignal()
    // On a phone the meter follows the phone: the router says how well it hears it.
    if (Date.now() - (session.snapshot?.at ?? 0) > 2500) await session.poll()
    const d = session.snapshot?.devices.find((x) => x.mac === who.mac)
    return d?.online && d.rssiDbm !== undefined ? { rssi: d.rssiDbm, noise: null, linkMbps: d.linkMbps ?? null, channel: null, band: d.band, widthMhz: null, quality: quality(d.rssiDbm) } : null
  },
  'POST /tools/scan': async () => {
    const [near, own] = [await wifiScan(), await wifiSignal()]
    return { near, own, best24: rateChannels(near, '2.4', own?.band === '2.4' ? own : undefined), best5: rateChannels(near, '5', own?.band === '5' ? own : undefined) }
  },
  'GET /speed': () => (db.prepare("SELECT data FROM runs WHERE kind = 'speed' ORDER BY id DESC LIMIT 30").all() as { data: string }[]).map((r) => JSON.parse(r.data)),
  'POST /speed': () => (speeding ??= speedTest((p) => emit('speed', p)).then((r) => { saveRun(session.router?.id ?? null, 'speed', r, r.at); return r }, () => { throw new RouterError('unreachable', 'The speed test server did not answer. Check the connection and try again.') }).finally(() => { speeding = null })),
}
/** What the screens are told when something goes wrong. The full story of a bug stays in the log. */
export function problem(e: unknown, route: string) {
  const code = e instanceof RouterError ? e.code : e instanceof SyntaxError ? 'invalid' : 'internal'
  if (code === 'internal') console.error(`${route}:`, e)
  return { code, message: code === 'internal' ? 'Something broke in Bawaba. The log has the details.' : (e as Error).message, ...(e instanceof RouterError ? { detail: e.detail } : {}) }
}
/** Reachable while the app lock is on. */
export const OPEN_WHILE_LOCKED = new Set(['GET /state', 'POST /unlock'])
