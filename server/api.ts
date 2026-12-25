import { aiAccess, callAi, shareReport } from './ai.ts'
import { autopilot, apply, benchmarkDns, checkup, dismiss, dnsFilters, history, lastReport, lastRun, undo } from './assistant.ts'
import { block, cutEveryone, extraTime, kick, leave, letIn, pause, protect, schedules, setAllowance, setDoor, setPriority } from './access.ts'
import { appLock } from './applock.ts'
import { bad, bool, call, int, privateIp, str, text, validIps, type Args } from './calls.ts'
import { db, logEvent, setting } from './db.ts'
import { families, identify } from './drivers/registry.ts'
import { normMac, RouterError } from './drivers/types.ts'
import { healthHistory } from './health.ts'
import { provider } from './isp.ts'
import { hasLogin, loadLogin } from './keychain.ts'
import { nativeKey } from './native.ts'
import { addPush, dropPush, pushKey, sendPush } from './notify.ts'
import { newCode, phoneState, setPhone, unpair, type Caller } from './phone.ts'
import { auto } from './autosign.ts'
import { appRoot, authenticate } from './os.ts'
import { FILTERS } from './dns-filters.ts'
import { openAtLogin, opensAtLogin } from './startup.ts'
import { emit, gatewayIp, hardwarePin, refused, runJobs, savedRouters, session } from './session.ts'
import { lookup, PRESETS, type DnsResult } from './tools/dns.ts'
import { macDns, setMacDns } from './tools/mac-dns.ts'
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
const target = async () => session.router?.host ?? (await gatewayIp()) ?? bad('No router found on this network.')
let speeding: Promise<SpeedResult> | null = null

/** The saved routers as the app shows them: which one this Mac is on, and which have a password waiting. */
async function routers(gateway: string | null) {
  const mac = (gateway && (await hardwarePin(gateway))?.slice(4)) || null
  return Promise.all(savedRouters().map(async ({ pin: _pin, mac: own, ...r }) => ({ ...r, here: r.host === gateway && (!own || own === mac), saved: r.family === 'any' || (await hasLogin(r.id)), refused: refused(r.id) })))
}

export const api: Record<string, Handler> = {
  'GET /state': async (_, who) => { const gateway = await gatewayIp(); return {
    locked: !who.phone && appLock.locked, phone: who.phone ? { mac: who.mac ?? null } : null,
    ...(!who.phone && appLock.locked ? {} : {
      routers: await routers(gateway), active: session.router?.id ?? null, auto: auto.status(), gateway, nativeKey: who.phone ? '' : nativeKey,
      supported: families.map((f) => ({ id: f.id, models: f.models })),
      settings: { notifications: setting.get('notifications', true), appLock: setting.get('appLock', false), dnsFilters: dnsFilters(), autopilot: autopilot(), customDns: setting.get('customDns', []), onboarded: setting.get('onboarded', false), ai: aiAccess(), isp: provider(), atLogin: opensAtLogin(), root: appRoot },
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
  'POST /connect-saved': (a) => session.connectSaved(text(a.id, 'Router'), a.again === true),
  // Always signs out. `left` names whoever the router would not let go of. Their record stays, so Devices still shows it after the next sign-in.
  'POST /disconnect': () => leave(async (left) => { await session.disconnect(); session.signedOut = true; return { left: left.map((d) => d.name) } }),
  'POST /forget': async (a) => {
    const id = text(a.id, 'Router')
    if (session.router?.id !== id) return session.forget(id)
    // Forgetting deletes the record of who is cut off, so it waits until nobody is.
    return leave(async (left, why) => { if (left.length) throw why; session.signedOut = true; return session.forget(id) })
  },
  'POST /router/rename': (a) => { session.rename(text(a.id, 'Router'), str(a.name, 'Name', 40).trim()); return { ok: true } },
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
    const m = mac(a), name = str(a.name, 'Name', 40).trim()
    db.prepare('UPDATE devices SET name = ?, seen_ack = 1 WHERE router = ? AND mac = ?').run(name || null, id(), m)
    logEvent(id(), 'renamed', { mac: m, name })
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
    return session.poll().then(runJobs)
  },
  'POST /schedule/toggle': (a) => { db.prepare('UPDATE schedules SET enabled = ? WHERE id = ? AND router = ?').run(bool(a.on, 'on') ? 1 : 0, int(a.id, 'Schedule', 1, 1e9), id()); return session.poll().then(runJobs) },
  'POST /schedule/delete': (a) => { db.prepare('DELETE FROM schedules WHERE id = ? AND router = ?').run(int(a.id, 'Schedule', 1, 1e9), id()); return session.poll().then(runJobs) },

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
      FROM usage u LEFT JOIN devices d ON d.router = u.router AND d.mac = u.mac WHERE u.router = ? AND u.mac != '' AND u.hour >= ? GROUP BY u.mac ORDER BY rx + tx DESC, online_sec DESC LIMIT 100`)
      .all(id(), Math.floor(Date.now() / 3_600_000) - days * 24)
  },
  'GET /health': (a) => healthHistory(Math.min(Math.max(Number(a.hours) || 24, 1), 720)),
  'GET /events': (a) => (db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(Math.min(Number(a.limit) || 300, 1000)) as { data: string }[]).map((e) => ({ ...e, data: JSON.parse(e.data) })),
  'POST /events/clear': () => { db.exec('DELETE FROM events'); return { ok: true } },

  // assistant
  'GET /assistant': () => ({ report: lastReport(), history: session.router ? history(session.router.id) : [], autopilot: autopilot() }),
  'POST /assistant/check': () => checkup(),
  'POST /assistant/apply': (a) => apply(text(a.key, 'Recommendation', 400), 'user'),
  'POST /assistant/undo': (a) => undo(int(a.id, 'Change', 1, 1e9)),
  'POST /assistant/dismiss': (a) => dismiss(text(a.key, 'Recommendation', 400), a.on !== false),
  'POST /settings': (a, who) => {
    if ((a.atLogin !== undefined || a.ai !== undefined) && who.phone) throw new RouterError('invalid', 'This is changed on the Mac.')
    if (a.dnsFilters !== undefined) setting.set('dnsFilters', Array.isArray(a.dnsFilters) && a.dnsFilters.every((f) => FILTERS.includes(f)) ? FILTERS.filter((f) => (a.dnsFilters as string[]).includes(f)) : bad('Unknown DNS filter.'))
    if (a.notifications !== undefined) setting.set('notifications', bool(a.notifications, 'notifications'))
    if (a.lang !== undefined) setting.set('lang', a.lang === 'ar' ? 'ar' : 'en')
    if (a.ai !== undefined) setting.set('ai', ['off', 'read', 'full'].includes(a.ai as string) ? a.ai : bad('Unknown AI access level.'))
    if (a.atLogin !== undefined) openAtLogin(bool(a.atLogin, 'atLogin'))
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

  // phones
  'GET /phone': () => phoneState(),
  'POST /phone': (a) => { setPhone(bool(a.on, 'on')); return phoneState() },
  'POST /phone/code': () => newCode(),
  'POST /phone/forget': (a, who) => { unpair(who.phone ?? int(a.id, 'Phone', 1, 1e9)); return { ok: true } },
  'GET /push/key': () => ({ key: pushKey() }),
  'POST /push': (a, who) => {
    const s = (a.sub ?? {}) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
    if (!/^https:\/\/[a-z0-9.-]+\.(googleapis\.com|apple\.com|mozilla\.com|windows\.com)\//i.test(s.endpoint ?? '')) bad('Unknown alert service.')
    addPush(who.phone ?? null, { endpoint: text(s.endpoint, 'Address', 2000), keys: { p256dh: text(s.keys?.p256dh, 'Key', 200), auth: text(s.keys?.auth, 'Key', 100) } })
    return { ok: true }
  },
  'POST /push/off': (a) => { dropPush(text(a.endpoint, 'Address', 2000)); return { ok: true } },
  'POST /push/test': () => sendPush({ title: 'Bawaba', body: '👋', url: '#/home', tag: 'test' }).then(() => ({ ok: true })),

  // AI apps
  'POST /ai': (a) => callAi(text(a.tool, 'Tool', 60), a.args),
  'GET /report': () => ({ text: shareReport() }),

  // tools
  'GET /dns': () => ({ presets: PRESETS, last: lastRun<DnsResult[]>('dns') }),
  'POST /dns/test': () => benchmarkDns((result, done, total) => emit('dns', { result, done, total })),
  'POST /tools/lookup': (a) => lookup(host(a.host), a.server ? validIps([a.server])[0] : undefined),
  'POST /tools/check': async () => quickCheck(await target()),
  'POST /tools/ping': (a) => ping(host(a.host), 10),
  'POST /tools/trace': (a) => traceroute(host(a.host)),
  'POST /tools/mtu': () => findMtu(),
  // This Mac's own DNS, so a phone does not get to change it.
  'GET /mac-dns': () => macDns(),
  'POST /mac-dns': async (a, who) => {
    if (who.phone) throw new RouterError('invalid', 'The DNS of the Mac is changed on the Mac.')
    const ips = Array.isArray(a.ips) && !a.ips.length ? [] : validIps(a.ips), was = await macDns(), now = await setMacDns(ips)
    // The old servers stay in the log, for an owner who had typed their own.
    logEvent(session.router?.id ?? null, 'mac_dns', { dns: ips.join(', ') || null, was: was?.servers.join(', ') || null })
    return now
  },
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
  'POST /speed': () => (speeding ??= speedTest((p) => emit('speed', p)).then((r) => { db.prepare('INSERT INTO runs (at, kind, data) VALUES (?, ?, ?)').run(r.at, 'speed', JSON.stringify(r)); return r }, () => { throw new RouterError('unreachable', 'The speed test server did not answer. Check the connection and try again.') }).finally(() => { speeding = null })),
}
/** Reachable while the app lock is on. */
export const OPEN_WHILE_LOCKED = new Set(['GET /state', 'POST /unlock'])
/** A phone can do everything but decide who else gets in, or work the lock of the Mac. */
export const MAC_ONLY = new Set(['GET /phone', 'POST /phone', 'POST /phone/code', 'POST /settings/app-lock', 'POST /unlock', 'POST /lock', 'POST /trust'])
