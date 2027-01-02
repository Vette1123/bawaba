import { atomic, db, logEvent, setting } from './db.ts'
import { createDriver, identify } from './drivers/registry.ts'
import { RouterHttp } from './drivers/http.ts'
import {
  ipMac, isIpMac, isRandomMac, macLabel, OPTIONAL, RouterError, type Credentials, type Device, type Driver, type LineStats, type RouterInfo, type WanStatus,
} from './drivers/types.ts'
import { notify } from './notify.ts'
import { forgetProvider } from './isp.ts'
import { certain, hardwarePin, later, ownIps, ownName, PACE, placeOf, realMacs, vouch, whenUnsure } from './os.ts'
import { forgetLogin, loadLogin, saveLogin } from './keychain.ts'

export interface SavedRouter { id: string; host: string; family: string; model: string; name: string | null; pin: string | null; username: string | null; last_used: number; mac?: string | null }
export interface DeviceView extends Device { name: string; isSelf: boolean; randomMac: boolean; isNew: boolean; pausedUntil: number | null; blockedBy: string[]; group: string | null; allowance: { minutes: number; used: number } | null; firstSeen: number; /** 0: never online while Bawaba watched. */ lastSeen: number; /** Only the router still remembers this one. */ stale?: boolean; rxBps?: number; txBps?: number }
export interface Snapshot {
  at: number
  router: { id: string; host: string; family: string; model: string; name: string | null }
  capabilities: string[]
  door: 'open' | 'ask'
  priority: { mac: string; until: number; mbps: number } | null
  info?: RouterInfo
  devices: DeviceView[]
  line?: LineStats
  wan?: WanStatus & { rxBps?: number; txBps?: number }
  error?: { code: string; message: string }
}

type Listener = (type: string, data: unknown) => void
const listeners = new Set<Listener>()
export const subscribe = (l: Listener) => { listeners.add(l); wake(); return () => listeners.delete(l) }
export const emit: Listener = (type, data) => { for (const l of listeners) l(type, data) }

/** This Mac's rows in the router's list: by hardware address, else whoever is online with this Mac's IP address. */
export function findSelf(devices: Pick<Device, 'mac' | 'ip' | 'online'>[], macs: Set<string>, ips: Set<string>): Set<string> {
  const byMac = devices.filter((d) => macs.has(d.mac))
  return new Set((byMac.length ? byMac : devices.filter((d) => d.online && ips.has(d.ip))).map((d) => d.mac))
}
type Named = { mac: string; hostname: string | null }
/** Phones make up a new hardware address now and then, but keep their name. */
const sameName = (a: Named, b: Named) => a.mac !== b.mac && !!a.hostname && a.hostname === b.hostname && isRandomMac(a.mac) && isRandomMac(b.mac)
/** A phone the owner knows, back under a new address. When the old address is online as well, these are two phones with one name. */
export const cameBack = (d: Named, known: (Named & { seen_ack: number })[], online: Set<string>) => known.some((k) => k.seen_ack && !online.has(k.mac) && sameName(k, d))
/** What a router keeps in its list long after it left: addresses nobody used while Bawaba watched, and the old ones of a phone that came back under another. */
export const isStale = (d: Named & { online: boolean; lastSeen: number }, all: (Named & { lastSeen: number })[]) =>
  !d.online && (!d.lastSeen || all.some((x) => x.lastSeen > d.lastSeen && sameName(x, d)))

/** MACs of this Mac, so the app can never cut off the machine it runs on. */
export const selfMacs = (): Set<string> => new Set([...realMacs(), ...(session.snapshot?.devices.filter((d) => d.isSelf).map((d) => d.mac) ?? [])])

/** Paired phones, kept by phone.ts. */
export const phoneMacs = new Set<string>()
/** This Mac and the owner's paired phones: never cut off along with everyone else. */
export const ownMacs = () => new Set([...selfMacs(), ...phoneMacs])

export { gatewayIp, hardwarePin } from './os.ts'

/** The pin to go on with, or a refusal when something else answers at this address. A router that learned HTTPS moves on to its certificate. */
export function pinFor(pin: string | undefined, secure: boolean, hardware: string | null): string | undefined {
  if (secure && !pin?.startsWith('mac:')) return pin
  if (pin && pin !== hardware) throw new RouterError('cert_changed', 'This does not look like the router you signed in to before.')
  return secure ? undefined : hardware ?? undefined
}

const routerRow = (id: string) => db.prepare('SELECT * FROM routers WHERE id = ?').get(id) as unknown as SavedRouter | undefined
export const savedRouters = () => db.prepare('SELECT * FROM routers ORDER BY last_used DESC').all() as unknown as SavedRouter[]

/** The router said no to the saved password: it changed, or on some models someone else was signed in. */
export const refused = (id: string) => setting.get(`refused:${id}`, false)

/** Bawaba has no way to sign in to this model, so nobody is asked for its password. */
export const unsupported = (id: string) => setting.get(`unsupported:${id}`, false)

/** The saved router that is really the one at this address. One saved before Bawaba kept hardware addresses still counts. */
export function sameRouter<R extends Pick<SavedRouter, 'host' | 'family' | 'mac'>>(rows: R[], host: string, family: string, mac: string | null): R | undefined {
  const here = rows.filter((r) => r.host === host && r.family === family)
  return here.find((r) => mac && r.mac === mac) ?? here.find((r) => !mac || !r.mac)
}

type Entry = Pick<SavedRouter, 'host' | 'family' | 'mac'>
/** One router can be kept twice: with its password, and from watching it without. The other of the two. */
export const otherEntry = <R extends Entry>(rows: R[], r: Entry): R | undefined =>
  rows.find((x) => x.host === r.host && (x.family === 'any') !== (r.family === 'any') && (!x.mac || !r.mac || x.mac === r.mac))

/** The entry this router had while it was only watched. A phone cannot read hardware addresses, so there one without an address counts. */
export function watchedBefore<R extends Pick<SavedRouter, 'host' | 'family' | 'mac'>>(rows: R[], host: string, mac: string | null): R | undefined {
  const was = sameRouter(rows, host, 'any', mac)
  return mac || !was?.mac ? was : undefined
}

/** Its password goes out only when this is certainly the owner's router, or when they say so. */
const sureOf = async (r: SavedRouter) => {
  if (!(await certain(r, setting.get(`always:${r.id}`, false)))) throw new RouterError('unsure', 'This may be another router at the same address.', { id: r.id, name: r.name ?? r.model })
}

class Session {
  #turn: Promise<unknown> = Promise.resolve()
  #connecting: { key: string; done: Promise<Snapshot | null> } | null = null
  driver: Driver | null = null
  router: SavedRouter | null = null
  /** The network this sign-in was made on, null when it did not say. Undefined before the first sign-in. */
  #place?: string | null
  #kept?: string
  snapshot: Snapshot | null = null
  /** When the last good reading began, on a clock that never jumps. */
  readAt = 0
  /** A counter the router did not give stays unknown: taken for zero, the next reading would count all it ever carried. */
  #last: { at: number; rx?: number; tx?: number; dev: Map<string, { rx?: number; tx?: number }> } | null = null
  #tick = 0
  /** The owner signed out and wants to stay out, so nothing signs in by itself. */
  signedOut = false

  get capabilities() {
    return this.driver ? OPTIONAL.filter((m) => typeof this.driver![m] === 'function') : []
  }

  /**
   * One conversation with the router at a time. Its write tokens work once, so a reading in the middle of a change would
   * spoil the change. Never call this from inside itself.
   */
  turn<T>(f: () => Promise<T>, check = true): Promise<T> {
    const run = this.#turn.then(async () => { if (check) await this.#still(); return f() })
    this.#turn = run.catch(() => {})
    return run
  }

  /**
   * Another home can have another router at the same address. A driver signs in again by itself when it has to, so it is
   * asked nothing once a different router answers there: this one's password would go to it. A router that does not say
   * which one it is counts as the same until the network changes.
   */
  async #still() {
    const r = this.router
    if (!r) return
    const now = r.mac ? await this.hardware(r.host) : null
    if (now && now !== `mac:${r.mac}`) throw new RouterError('elsewhere', 'This Mac is on another router now.', { id: r.id, name: r.name ?? r.model })
    const place = now ? null : await placeOf(r.host)
    if (!place || place === this.#place) return
    if (this.#place !== undefined) await sureOf(r)
    this.#place = place
  }

  get connecting() { return !!this.#connecting }
  hardware = hardwarePin
  /** Ends whatever only Bawaba would have ended on the present router, then runs `go`. */
  beforeLeaving: <T>(go: () => Promise<T>) => Promise<T> = (go) => go()

  /**
   * A second tap while the first sign-in is still running shares it: each extra try could cost one of the router's three.
   * Another router, or another password, waits its turn instead of being answered with the first one's result.
   */
  async connect(host: string, creds: Credentials | null, remember: boolean, as: { id?: string; name?: string; sure?: boolean } = {}): Promise<Snapshot | null> {
    const key = JSON.stringify([host, creds?.username, creds?.password, as.id, as.sure])
    while (this.#connecting && this.#connecting.key !== key) await this.#connecting.done.catch(() => {})
    // Bawaba was about to sign in by itself, and the owner was quicker.
    if (as.id && !as.sure && this.router?.id === as.id && this.snapshot && !this.snapshot.error) return this.snapshot
    this.#connecting ??= { key, done: this.#connect(host, creds, remember, as).finally(() => { this.#connecting = null }) }
    return this.#connecting.done
  }

  /**
   * Who answers at this address, and which saved router that is. Another router can sit at the same address in another
   * home, and it must not be handed this one's password. `watch` is without a sign-in, so any router will do.
   */
  async locate(host: string, watch: boolean, id?: string) {
    const want = id ? routerRow(id) : undefined
    // Nothing is sent to a router that is only watched, so its model does not have to be found out again.
    // One that could not be signed in to is asked again: a newer Bawaba may know it.
    let cannot: boolean | undefined
    const found = watch && want?.family === 'any' && !unsupported(want.id) ? { family: 'any', model: want.model, secure: false } : await identify(host).then((f) => { cannot = f.family === 'any'; return f }, (e: RouterError) => {
      if (!watch || e.code !== 'unreachable') throw e
      return { family: 'any', model: want?.model ?? 'Router', secure: false } // no web page, but still the way to the internet
    })
    if (watch) found.family = 'any'
    const hardware = await this.hardware(host), mac = hardware?.slice(4) ?? null
    if (want && ((want.mac && mac && want.mac !== mac) || want.family !== found.family)) {
      if (found.family === 'any' && want.mac === mac) throw new RouterError('unreachable', 'The router is still starting.', { why: 'starting' })
      throw new RouterError('elsewhere', 'This Mac is on another router now.', { id: want.id, name: want.name ?? want.model })
    }
    if (!watch && found.family === 'any') throw new RouterError('unsupported', 'Bawaba cannot sign in to this router yet.')
    return { found, cannot, hardware, mac, known: want ?? sameRouter(savedRouters(), host, found.family, mac) }
  }

  /** Without `creds` Bawaba only watches from this Mac, and nothing on the router is read or changed. */
  async #connect(host: string, creds: Credentials | null, remember: boolean, as: { id?: string; name?: string; sure?: boolean }) {
    const { found, cannot, hardware, mac, known } = await this.locate(host, !creds, as.id)
    if (creds?.known && known && !as.sure) await sureOf(known)
    const place = await placeOf(host)
    const id = known?.id ?? `${found.family}@${host}${mac ? `#${mac}` : ''}`
    let pin = known?.pin ?? undefined
    pin = creds ? pinFor(pin, found.secure, hardware ?? whenUnsure(pin)) : hardware ?? undefined
    const http = new RouterHttp(host, { secure: found.secure, ...(creds && { pin: found.secure ? pin : undefined, onPin: (fp: string) => (pin = fp) }) })
    const driver = createDriver(found.family, http)
    try {
      if (creds) await this.turn(() => driver.login(creds), false)
      // One that is not saved says nothing about the network the saved one belongs to.
      if (creds && (remember || creds.known)) await vouch(id)
    } catch (e) {
      logEvent(id, 'login_failed', { code: (e as RouterError).code ?? 'error' })
      if (known && (e as RouterError).code === 'cert_changed') (e as RouterError).detail.id = known.id
      throw e
    }
    // Only now, so a switch that fails leaves the present router and its pauses as they were.
    await (this.router && (this.router.id !== id || !creds) ? this.beforeLeaving(() => this.disconnect()) : this.disconnect())
    // Watched without a password until now: its names and history carry on under the real entry.
    const watched = creds ? watchedBefore(savedRouters(), host, mac) : undefined
    if (watched) {
      for (const t of ['devices', 'usage', 'events', 'runs', 'health']) {
        db.prepare(`UPDATE OR IGNORE ${t} SET router = ? WHERE router = ?`).run(id, watched.id)
        db.prepare(`DELETE FROM ${t} WHERE router = ?`).run(watched.id) // what the real entry already has
      }
      db.prepare('DELETE FROM routers WHERE id = ?').run(watched.id)
    }
    db.prepare(`INSERT INTO routers (id, host, family, model, pin, username, last_used, name, mac) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET model = excluded.model, pin = excluded.pin, username = excluded.username, last_used = excluded.last_used,
        name = coalesce(excluded.name, name), mac = coalesce(excluded.mac, mac)`)
      .run(id, host, found.family, found.model, pin ?? null, creds?.username ?? null, Date.now(), as.name || known?.name || watched?.name || otherEntry(savedRouters(), { host, family: found.family, mac })?.name || null, mac)
    if (cannot !== undefined) setting.set(`unsupported:${id}`, cannot)
    this.driver = driver
    this.router = routerRow(id)!
    this.#place = place
    this.#last = null
    this.#tick = 0
    this.signedOut = false
    logEvent(id, !creds ? 'watching' : 'connected', { model: found.model })
    forgetProvider()
    // The first reading can take seconds. Until then the screens show the last one, with its time. Nothing here acts on it.
    const last = setting.get<Snapshot | null>(`last:${id}`, null)
    if (last && Date.now() - last.at < 86_400_000) emit('snapshot', { ...last, capabilities: this.capabilities, router: { ...last.router, name: this.router.name } })
    await this.#keepSession()
    await this.poll()
    if (creds && remember) await saveLogin(id, { ...creds, session: driver.session?.() })
    // A new password that is not saved says nothing about the refused one that is.
    if (creds && (remember || creds.known)) setting.set(`refused:${id}`, false)
    return this.snapshot
  }

  /**
   * A refused password is kept but never sent again by itself: three misses lock the router. `again` is the owner asking
   * for it, and `sure` is their word that this router is theirs.
   */
  async connectSaved(id: string, again = false, sure = false) {
    const r = routerRow(id)
    if (r?.family === 'any') return this.connect(r.host, null, false, { id })
    const creds = r && (await loadLogin(id))
    if (!r || !creds || (!again && refused(id))) throw new RouterError('bad_credentials', 'No saved login for this router.', { noLogin: true })
    try {
      return await this.connect(r.host, { ...creds, known: true }, false, { id, sure })
    } catch (e) {
      // A refusal the router did not count as a miss means another admin was signed in, so the password stays.
      if ((e as RouterError).code === 'bad_credentials' && (e as RouterError).detail.counted !== false) setting.set(`refused:${id}`, true)
      throw e
    }
  }

  async disconnect() {
    const d = this.driver
    this.driver = null
    this.router = null
    this.snapshot = null
    if (d) await this.turn(() => d.logout(), false).catch(() => {})
    emit('snapshot', null)
  }

  async forget(id: string) {
    if (this.router?.id === id) await this.disconnect()
    await forgetLogin(id)
    for (const t of ['devices', 'usage', 'blocks', 'schedules', 'allowances', 'passes', 'events', 'runs', 'health', 'actions']) db.prepare(`DELETE FROM ${t} WHERE router = ?`).run(id)
    for (const k of ['door', 'priority', 'lockdown', 'checked', 'refused', 'unsupported', 'always', 'last', 'report']) db.prepare('DELETE FROM settings WHERE key = ?').run(`${k}:${id}`)
    db.prepare('DELETE FROM routers WHERE id = ?').run(id)
  }

  /** What the owner calls this router. Empty goes back to its model. */
  rename(id: string, name: string) {
    if (!db.prepare('UPDATE routers SET name = ? WHERE id = ?').run(name || null, id).changes) throw new RouterError('invalid', 'That router is not saved here.')
    if (this.router?.id !== id) return
    this.router.name = name || null
    if (this.snapshot) { this.snapshot = { ...this.snapshot, router: { ...this.snapshot.router, name: name || null } }; emit('snapshot', this.snapshot) }
  }

  need(): { driver: Driver; router: SavedRouter } {
    if (!this.driver || !this.router) throw new RouterError('expired', 'Not signed in to a router.')
    return { driver: this.driver, router: this.router }
  }

  poll() {
    return this.turn(() => this.#poll(), false)
  }

  async #poll() {
    if (!this.driver || !this.router) return // signed out while this waited for its turn
    const { driver, router } = this.need()
    const slow = this.#tick++ % 4 === 0
    const began = performance.now()
    const prev = this.snapshot
    const snap: Snapshot = {
      at: Date.now(), capabilities: this.capabilities, door: setting.get(`door:${router.id}`, 'open'), priority: setting.get(`priority:${router.id}`, null), devices: prev?.devices ?? [], info: prev?.info, line: prev?.line, wan: prev?.wan,
      router: { id: router.id, host: router.host, family: router.family, model: router.model, name: router.name },
    }
    const soft = async <T>(p: Promise<T> | undefined): Promise<T | undefined> => {
      try { return await p } catch (e) { if (['unreachable', 'expired', 'bad_credentials', 'locked', 'cert_changed', 'session_busy'].includes((e as RouterError).code)) throw e; return undefined }
    }
    try {
      await this.#still()
      const raw = await driver.devices()
      if (slow) {
        snap.info = (await soft(driver.info())) ?? snap.info
        snap.line = (await soft(driver.line?.())) ?? snap.line
      }
      snap.wan = (await soft(driver.wan?.())) ?? snap.wan
      this.#record(router, snap, raw)
      if (prev?.error) logEvent(router.id, 'router_back')
    } catch (e) {
      const err = e instanceof RouterError ? e : new RouterError('unreachable', String((e as Error).message))
      snap.error = { code: err.code, message: err.message }
      if (prev?.error?.code !== err.code) logEvent(router.id, 'router_error', { code: err.code })
    }
    if (this.router?.id !== router.id) return
    this.snapshot = snap
    if (!snap.error) this.readAt = began
    if (!snap.error && slow) setting.set(`last:${router.id}`, snap)
    emit('snapshot', snap)
    if (!snap.error) await this.#keepSession()
  }

  /** With the saved password, so that Bawaba can come back to it. Without one there is nothing to come back with. */
  async #keepSession() {
    const now = this.driver?.session?.(), id = this.router?.id
    if (!now || !id || now === this.#kept) return
    this.#kept = now
    try {
      const login = await loadLogin(id)
      if (login && login.username === this.router?.username && login.session !== now) await saveLogin(id, { ...login, session: now })
    } catch { /* only the next start is slower for it */ }
  }

  #record(router: SavedRouter, snap: Snapshot, raw: Device[]) {
    const now = snap.at
    const hour = Math.floor(now / 3_600_000)
    const last = this.#last
    const secs = last ? (now - last.at) / 1000 : 0
    // Counters reset on reboot and wrap at 32 bits on some models; a backwards step counts from zero.
    const delta = (cur?: number, old?: number) => (cur === undefined || old === undefined ? 0 : cur >= old ? cur - old : cur)
    const addUsage = db.prepare(`INSERT INTO usage (router, mac, hour, rx, tx, online_sec) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (router, mac, hour) DO UPDATE SET rx = rx + excluded.rx, tx = tx + excluded.tx, online_sec = online_sec + excluded.online_sec`)
    const known = new Map((db.prepare('SELECT * FROM devices WHERE router = ?').all(router.id) as unknown as { mac: string; hostname: string | null; name: string | null; grp: string | null; first_seen: number; last_seen: number; seen_ack: number }[]).map((d) => [d.mac, d]))
    const blocks = Map.groupBy(db.prepare('SELECT mac, reason, until FROM blocks WHERE router = ?').all(router.id) as unknown as { mac: string; reason: string; until: number | null }[], (b) => b.mac)
    const day = new Date(now); day.setHours(0, 0, 0, 0)
    const allowed = new Map((db.prepare(`SELECT a.mac, a.minutes + iif(a.extra_day = ?, a.extra, 0) AS minutes, (SELECT coalesce(sum(online_sec), 0) FROM usage u WHERE u.router = a.router AND u.mac = a.mac AND u.hour >= ?) / 60 AS used FROM allowances a WHERE a.router = ?`)
      .all(`${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`, Math.floor(day.getTime() / 3_600_000), router.id) as unknown as { mac: string; minutes: number; used: number }[]).map((a) => [a.mac, { minutes: a.minutes, used: a.used }]))
    // Watching without a password on Android knows IP addresses only, so nobody can be called new until the router says who is who.
    const firstScan = ![...known.keys()].some((mac) => !isIpMac(mac))
    const online = new Set(raw.filter((d) => d.online).map((d) => d.mac))
    const planned = new Set((db.prepare('SELECT mac FROM schedules WHERE router = ?').all(router.id) as { mac: string }[]).map((s) => s.mac))
    const self = findSelf(raw, realMacs(), ownIps())
    const upsert = db.prepare(`INSERT INTO devices (router, mac, hostname, ip, band, first_seen, last_seen, seen_ack) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (router, mac) DO UPDATE SET hostname = coalesce(nullif(excluded.hostname, ''), hostname), ip = coalesce(nullif(excluded.ip, ''), ip), band = excluded.band, last_seen = excluded.last_seen`)

    atomic(() => {
      snap.devices = raw.map((d) => {
        const k = known.get(d.mac)
        const isSelf = self.has(d.mac)
        const expected = firstScan || isSelf || isIpMac(d.mac)
        if (d.online || !k) upsert.run(router.id, d.mac, d.hostname, d.ip, d.band, now, d.online ? now : 0, expected ? 1 : 0)
        if (!k && !expected && d.online) {
          logEvent(router.id, 'device_joined', { mac: d.mac, name: d.hostname })
          if (snap.door === 'open' && !cameBack(d, [...known.values()], online)) notify('joined', { name: d.hostname || macLabel(d.mac) }, 'devices')
        }
        const old = last?.dev.get(d.mac)
        const rx = delta(d.rxBytes, old?.rx), tx = delta(d.txBytes, old?.tx)
        if (d.online && secs) addUsage.run(router.id, d.mac, hour, rx, tx, Math.round(Math.min(secs, PACE.gapSec)))
        return {
          ...d, isSelf, randomMac: isRandomMac(d.mac) && d.mac !== ipMac(d.ip), name: k?.name || d.hostname || (isSelf ? ownName() : ''),
          isNew: !expected && !(k?.seen_ack ?? 0), pausedUntil: blocks.get(d.mac)?.find((b) => b.reason === 'pause')?.until ?? null,
          blockedBy: blocks.get(d.mac)?.map((b) => b.reason) ?? [], group: k?.grp ?? null, allowance: allowed.get(d.mac) ?? null,
          firstSeen: k?.first_seen ?? now, lastSeen: d.online ? now : k?.last_seen ?? 0,
          ...(secs && d.rxBytes !== undefined ? { rxBps: (rx * 8) / secs, txBps: (tx * 8) / secs } : {}),
        }
      })
      // Whatever the owner gave a name, a rule or a limit stays in sight, so it can be taken away again.
      for (const d of snap.devices) {
        const kept = known.get(d.mac)?.name || d.isSelf || d.blocked || d.blockedBy.length || d.group || d.allowance || d.limitDownMbps || d.limitUpMbps || planned.has(d.mac)
        if (!kept && isStale(d, snap.devices)) d.stale = true
      }
      if (snap.wan?.rxBytes !== undefined && last && secs) {
        const rx = delta(snap.wan.rxBytes, last.rx), tx = delta(snap.wan.txBytes, last.tx)
        addUsage.run(router.id, '', hour, rx, tx, Math.round(Math.min(secs, PACE.gapSec)))
        if (last.rx !== undefined) snap.wan = { ...snap.wan, rxBps: (rx * 8) / secs, txBps: (tx * 8) / secs }
      }
    })
    this.#last = {
      at: now, rx: snap.wan?.rxBytes, tx: snap.wan?.txBytes,
      dev: new Map(raw.filter((d) => d.rxBytes !== undefined).map((d) => [d.mac, { rx: d.rxBytes, tx: d.txBytes }])),
    }
  }
}

export const session = new Session()

// ---- background loop: fast while someone is looking, slow otherwise

let timer: NodeJS.Timeout | undefined
let running = false, again = false
type Job = () => Promise<number | null | void>
const jobs: Job[] = []
let due = Infinity
/** Runs after every poll (timed pauses, assistant). A job may return the next moment it has to run on time. */
export const everyPoll = (fn: Job) => { jobs.push(fn) }

export async function runJobs() {
  due = Infinity
  for (const j of jobs) {
    const at = await j().catch((e) => console.error('job failed:', e.message)) ?? Infinity
    // What is past already was just tried. Counting it would start the next round at once, and the one after that.
    if (at > Date.now()) due = Math.min(due, at)
  }
}

async function loop() {
  // Asked for while it runs: it starts once more right after, instead of a minute later.
  if (running) { again = true; return }
  running = true
  clearTimeout(timer)
  try {
    if (session.driver) await session.poll()
    await runJobs()
  } catch (e) {
    console.error('poll failed:', (e as Error).message)
  } finally {
    running = false
    const rest = listeners.size ? 8_000 : PACE.idleMs, left = due - Date.now()
    // Nothing left means it came while a later job, such as a checkup, was still busy.
    timer = later(loop, again || left <= 0 ? 0 : Math.min(rest, left + 500))
    again = false
  }
}
export const wake = () => { clearTimeout(timer); timer = later(loop, 0) }
