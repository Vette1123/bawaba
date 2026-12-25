import { execFile, execFileSync } from 'node:child_process'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { db, logEvent, setting } from './db.ts'
import { createDriver, identify } from './drivers/registry.ts'
import { RouterHttp } from './drivers/http.ts'
import {
  isRandomMac, OPTIONAL, RouterError, type Credentials, type Device, type Driver, type LineStats, type RouterInfo, type WanStatus,
} from './drivers/types.ts'
import { notify } from './notify.ts'
import { forgetLogin, loadLogin, saveLogin } from './keychain.ts'

export interface SavedRouter { id: string; host: string; family: string; model: string; name: string | null; pin: string | null; username: string | null; last_used: number }
export interface DeviceView extends Device { name: string; isSelf: boolean; randomMac: boolean; isNew: boolean; pausedUntil: number | null; blockedBy: string[]; group: string | null; allowance: { minutes: number; used: number } | null; firstSeen: number; lastSeen: number; rxBps?: number; txBps?: number }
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

/** What macOS 27 tells an app instead of the real hardware address. */
const HIDDEN = '02:00:00:00:00:00'
const interfaces = () => Object.values(networkInterfaces()).flat().filter((i) => !!i && !i.internal) as NetworkInterfaceInfo[]
/** macOS hides this Mac's hardware address from Node, but its own ifconfig still shows it. */
const hardware = () => { try { return execFileSync('/sbin/ifconfig', ['-a'], { encoding: 'utf8', timeout: 3000 }) } catch { return '' } }

/** This Mac's rows in the router's list: by hardware address, else whoever is online with this Mac's IP address. */
export function findSelf(devices: Pick<Device, 'mac' | 'ip' | 'online'>[], macs: Set<string>, ips: Set<string>): Set<string> {
  const byMac = devices.filter((d) => macs.has(d.mac))
  return new Set((byMac.length ? byMac : devices.filter((d) => d.online && ips.has(d.ip))).map((d) => d.mac))
}
const realMacs = () => new Set([...interfaces().map((i) => i.mac), ...[...hardware().matchAll(/\bether ([0-9a-f:]{17})/gi)].map((m) => m[1]!)].map((m) => m.toUpperCase()).filter((m) => m !== HIDDEN))
/** MACs of this Mac, so the app can never cut off the machine it runs on. */
export const selfMacs = (): Set<string> => new Set([...realMacs(), ...(session.snapshot?.devices.filter((d) => d.isSelf).map((d) => d.mac) ?? [])])

/** Paired phones, kept by phone.ts. */
export const phoneMacs = new Set<string>()
/** This Mac and the owner's paired phones: never cut off along with everyone else. */
export const ownMacs = () => new Set([...selfMacs(), ...phoneMacs])

export function gatewayIp(): Promise<string | null> {
  return new Promise((r) => execFile('/sbin/route', ['-n', 'get', 'default'], { timeout: 5000 }, (_e, out) => r(out?.match(/gateway: ([\d.]+)/)?.[1] ?? null)))
}

/** `mac:` and the router's hardware address: the only way to know a router that has no certificate. */
export const hardwarePin = (ip: string): Promise<string | null> =>
  new Promise((r) => execFile('/usr/sbin/arp', ['-n', ip], { timeout: 3000 }, (_e, out) => { const m = out?.match(/ at ([0-9a-f:]{11,17}) on /i)?.[1]; r(m ? `mac:${m}` : null) }))

/** The pin to go on with, or a refusal when something else answers at this address. A router that learned HTTPS moves on to its certificate. */
export function pinFor(pin: string | undefined, secure: boolean, hardware: string | null): string | undefined {
  if (secure && !pin?.startsWith('mac:')) return pin
  if (pin && pin !== hardware) throw new RouterError('cert_changed', 'This does not look like the router you signed in to before.')
  return secure ? undefined : hardware ?? undefined
}

const routerRow = (id: string) => db.prepare('SELECT * FROM routers WHERE id = ?').get(id) as unknown as SavedRouter | undefined
export const savedRouters = () => db.prepare('SELECT * FROM routers ORDER BY last_used DESC').all() as unknown as SavedRouter[]

class Session {
  #turn: Promise<unknown> = Promise.resolve()
  #connecting: { key: string; done: Promise<Snapshot | null> } | null = null
  driver: Driver | null = null
  router: SavedRouter | null = null
  snapshot: Snapshot | null = null
  /** When the last good reading began, on a clock that never jumps. */
  readAt = 0
  #last: { at: number; rx: number; tx: number; dev: Map<string, { rx: number; tx: number }> } | null = null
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
  turn<T>(f: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(f)
    this.#turn = run.catch(() => {})
    return run
  }

  /**
   * A second tap while the first sign-in is still running shares it: each extra try could cost one of the router's three.
   * Another router, or another password, waits its turn instead of being answered with the first one's result.
   */
  async connect(host: string, creds: Credentials, remember: boolean): Promise<Snapshot | null> {
    const key = JSON.stringify([host, creds.username, creds.password])
    while (this.#connecting && this.#connecting.key !== key) await this.#connecting.done.catch(() => {})
    this.#connecting ??= { key, done: this.#connect(host, creds, remember).finally(() => { this.#connecting = null }) }
    return this.#connecting.done
  }

  async #connect(host: string, creds: Credentials, remember: boolean) {
    const found = await identify(host)
    const id = `${found.family}@${host}`
    const known = routerRow(id)
    let pin = known?.pin ?? undefined
    // Another router can sit at the same address in another home. It must not be handed this one's password.
    pin = pinFor(pin, found.secure, !found.secure || pin?.startsWith('mac:') ? await hardwarePin(host) : null)
    const http = new RouterHttp(host, { secure: found.secure, pin: found.secure ? pin : undefined, onPin: (fp) => (pin = fp) })
    const driver = createDriver(found.family, http)
    try {
      await this.turn(() => driver.login(creds))
    } catch (e) {
      logEvent(id, 'login_failed', { code: (e as RouterError).code ?? 'error' })
      throw e
    }
    await this.disconnect()
    db.prepare(`INSERT INTO routers (id, host, family, model, pin, username, last_used) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET model = excluded.model, pin = excluded.pin, username = excluded.username, last_used = excluded.last_used`)
      .run(id, host, found.family, found.model, pin ?? null, creds.username, Date.now())
    this.driver = driver
    this.router = routerRow(id)!
    this.#last = null
    this.#tick = 0
    this.signedOut = false
    logEvent(id, 'connected', { model: found.model })
    await this.poll()
    if (remember) await saveLogin(id, creds)
    return this.snapshot
  }

  async connectSaved(id: string) {
    const r = routerRow(id)
    const creds = r && (await loadLogin(id))
    if (!r || !creds) throw new RouterError('bad_credentials', 'No saved login for this router.', { noLogin: true })
    try {
      return await this.connect(r.host, { ...creds, known: true }, false)
    } catch (e) {
      // A refused saved password must not be retried on every start: three misses lock the router.
      // A refusal the router did not count as a miss means another admin was signed in, so the password stays.
      if ((e as RouterError).code === 'bad_credentials' && (e as RouterError).detail.counted !== false) await forgetLogin(id)
      throw e
    }
  }

  async disconnect() {
    const d = this.driver
    this.driver = null
    this.router = null
    this.snapshot = null
    if (d) await this.turn(() => d.logout()).catch(() => {})
    emit('snapshot', null)
  }

  async forget(id: string) {
    if (this.router?.id === id) await this.disconnect()
    await forgetLogin(id)
    for (const t of ['devices', 'usage', 'blocks', 'schedules', 'allowances', 'passes', 'events']) db.prepare(`DELETE FROM ${t} WHERE router = ?`).run(id)
    for (const k of ['door', 'priority', 'lockdown', 'checked']) db.prepare('DELETE FROM settings WHERE key = ?').run(`${k}:${id}`)
    db.prepare('DELETE FROM routers WHERE id = ?').run(id)
  }

  need(): { driver: Driver; router: SavedRouter } {
    if (!this.driver || !this.router) throw new RouterError('expired', 'Not signed in to a router.')
    return { driver: this.driver, router: this.router }
  }

  poll() {
    return this.turn(() => this.#poll())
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
      const raw = await driver.devices()
      if (slow) {
        snap.info = (await soft(driver.info())) ?? snap.info
        snap.line = (await soft(driver.line?.())) ?? snap.line
      }
      snap.wan = (await soft(driver.wan?.())) ?? snap.wan
      this.#record(router, snap, raw)
    } catch (e) {
      const err = e instanceof RouterError ? e : new RouterError('unreachable', String((e as Error).message))
      snap.error = { code: err.code, message: err.message }
      if (prev?.error?.code !== err.code) logEvent(router.id, 'router_error', { code: err.code })
    }
    if (this.router?.id !== router.id) return
    this.snapshot = snap
    if (!snap.error) this.readAt = began
    emit('snapshot', snap)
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
    const known = new Map((db.prepare('SELECT * FROM devices WHERE router = ?').all(router.id) as unknown as { mac: string; name: string | null; grp: string | null; first_seen: number; last_seen: number; seen_ack: number }[]).map((d) => [d.mac, d]))
    const blocks = Map.groupBy(db.prepare('SELECT mac, reason, until FROM blocks WHERE router = ?').all(router.id) as unknown as { mac: string; reason: string; until: number | null }[], (b) => b.mac)
    const day = new Date(now); day.setHours(0, 0, 0, 0)
    const allowed = new Map((db.prepare(`SELECT a.mac, a.minutes + iif(a.extra_day = ?, a.extra, 0) AS minutes, (SELECT coalesce(sum(online_sec), 0) FROM usage u WHERE u.router = a.router AND u.mac = a.mac AND u.hour >= ?) / 60 AS used FROM allowances a WHERE a.router = ?`)
      .all(`${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`, Math.floor(day.getTime() / 3_600_000), router.id) as unknown as { mac: string; minutes: number; used: number }[]).map((a) => [a.mac, { minutes: a.minutes, used: a.used }]))
    const firstScan = known.size === 0
    const self = findSelf(raw, realMacs(), new Set(interfaces().map((i) => i.address)))
    const upsert = db.prepare(`INSERT INTO devices (router, mac, hostname, ip, band, first_seen, last_seen, seen_ack) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (router, mac) DO UPDATE SET hostname = coalesce(nullif(excluded.hostname, ''), hostname), ip = coalesce(nullif(excluded.ip, ''), ip), band = excluded.band, last_seen = excluded.last_seen`)

    db.exec('BEGIN')
    snap.devices = raw.map((d) => {
      const k = known.get(d.mac)
      const isSelf = self.has(d.mac)
      if (d.online || !k) upsert.run(router.id, d.mac, d.hostname, d.ip, d.band, now, d.online ? now : 0, firstScan || isSelf ? 1 : 0)
      if (!k && !firstScan && d.online && !isSelf) {
        logEvent(router.id, 'device_joined', { mac: d.mac, name: d.hostname })
        if (snap.door === 'open') notify('joined', { name: d.hostname || d.mac }, 'devices')
      }
      const old = last?.dev.get(d.mac)
      const rx = delta(d.rxBytes, old?.rx), tx = delta(d.txBytes, old?.tx)
      if (d.online && secs) addUsage.run(router.id, d.mac, hour, rx, tx, Math.round(Math.min(secs, 180)))
      return {
        ...d, isSelf, randomMac: isRandomMac(d.mac), name: k?.name || d.hostname || '',
        isNew: !isSelf && !firstScan && !(k?.seen_ack ?? 0), pausedUntil: blocks.get(d.mac)?.find((b) => b.reason === 'pause')?.until ?? null,
        blockedBy: blocks.get(d.mac)?.map((b) => b.reason) ?? [], group: k?.grp ?? null, allowance: allowed.get(d.mac) ?? null,
        firstSeen: k?.first_seen ?? now, lastSeen: d.online ? now : k?.last_seen ?? 0,
        ...(secs && d.rxBytes !== undefined ? { rxBps: (rx * 8) / secs, txBps: (tx * 8) / secs } : {}),
      }
    })
    if (snap.wan?.rxBytes !== undefined && last && secs) {
      const rx = delta(snap.wan.rxBytes, last.rx), tx = delta(snap.wan.txBytes, last.tx)
      addUsage.run(router.id, '', hour, rx, tx, Math.round(Math.min(secs, 180)))
      snap.wan = { ...snap.wan, rxBps: (rx * 8) / secs, txBps: (tx * 8) / secs }
    }
    db.exec('COMMIT')
    this.#last = {
      at: now, rx: snap.wan?.rxBytes ?? 0, tx: snap.wan?.txBytes ?? 0,
      dev: new Map(raw.filter((d) => d.rxBytes !== undefined).map((d) => [d.mac, { rx: d.rxBytes!, tx: d.txBytes ?? 0 }])),
    }
  }
}

export const session = new Session()

// ---- background loop: fast while someone is looking, slow otherwise

let timer: NodeJS.Timeout | undefined
let running = false
const jobs: (() => Promise<void>)[] = []
/** Runs after every poll (timed pauses, assistant). */
export const everyPoll = (fn: () => Promise<void>) => { jobs.push(fn) }

export async function runJobs() {
  for (const j of jobs) await j().catch((e) => console.error('job failed:', e.message))
}

async function loop() {
  if (running) return
  running = true
  clearTimeout(timer)
  try {
    if (session.driver) await session.poll()
    await runJobs()
  } catch (e) {
    console.error('poll failed:', (e as Error).message)
  } finally {
    running = false
    timer = setTimeout(loop, listeners.size ? 8_000 : 60_000).unref() // the open port keeps the app alive, not this
  }
}
export const wake = () => { clearTimeout(timer); timer = setTimeout(loop, 0).unref() }
