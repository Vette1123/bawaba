/**
 * Everything Bawaba asks the computer itself for. This is the Mac's version. The Android app builds the same server with
 * its own answers in place of this file and keychain.ts, so nothing else in server/ that the app uses may call the system.
 */
import { execFile, execFileSync } from 'node:child_process'
import { constants } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { chmodSync, mkdirSync } from 'node:fs'
import http, { type IncomingHttpHeaders } from 'node:http'
import https from 'node:https'
import { connect } from 'node:net'
import { homedir, hostname, networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TLSSocket } from 'node:tls'
import { RouterError } from './drivers/types.ts'
import type { Hop, Neighbor, Signal } from './tools/net.ts'

export { Resolver } from 'node:dns/promises'

const sh = (cmd: string, args: string[], timeout: number) =>
  new Promise<string>((resolve) => execFile(cmd, args, { timeout, maxBuffer: 1 << 20, env: { ...process.env, LC_ALL: 'C' } }, (_e, out) => resolve(out ?? '')))
const jxa = async <T>(script: string, timeout: number): Promise<T | null> => {
  try { return JSON.parse(await sh('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], timeout)) as T } catch { return null }
}

export const appRoot = join(import.meta.dirname, '..')
/** A timer that never keeps Bawaba open by itself: the open port does that. */
export const later = (f: () => void, ms: number) => setTimeout(f, ms).unref()

/** How often to look at the router while nobody watches, and the longest gap between two looks that still counts as time online. */
export const PACE = { idleMs: 60_000, gapSec: 180 }

// ---- storage

/** Asked for when it is needed, not on import, so tests can point it at a folder of their own first. */
export const dataFolder = () => process.env.BAWABA_DATA ?? join(homedir(), 'Library/Application Support/Bawaba')
export function openDatabase(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = join(folder, 'bawaba.db')
  const db = new DatabaseSync(file)
  chmodSync(file, 0o600)
  return db
}

// ---- this machine and its network

/** What macOS 27 tells an app instead of the real hardware address. */
const HIDDEN = '02:00:00:00:00:00'
const interfaces = () => Object.values(networkInterfaces()).flat().filter((i) => !!i && !i.internal) as NetworkInterfaceInfo[]
/** macOS hides this Mac's hardware address from Node, but its own ifconfig still shows it. */
const hardware = () => { try { return execFileSync('/sbin/ifconfig', ['-a'], { encoding: 'utf8', timeout: 3000 }) } catch { return '' } }
export const realMacs = () => new Set([...interfaces().map((i) => i.mac), ...[...hardware().matchAll(/\bether ([0-9a-f:]{17})/gi)].map((m) => m[1]!)].map((m) => m.toUpperCase()).filter((m) => m !== HIDDEN))
export const ownName = () => hostname().replace(/\.local$/, '')
export const ownIps = () => new Set(interfaces().map((i) => i.address))
export const ownNetworks = (): { address: string; netmask: string }[] => interfaces().filter((i) => i.family === 'IPv4')
/** Who this machine has heard from: `arp -anl`. */
export const arpText = () => sh('/usr/sbin/arp', ['-anl'], 5000)
/** One empty packet makes this machine look the address up, which is the question every device answers, even a silent one. */
export async function knock(ips: string[]) {
  const s = createSocket('udp4')
  s.on('error', () => {})
  await Promise.all(ips.map((ip) => new Promise<void>((r) => s.send(Buffer.alloc(0), 9, ip, () => r()))))
  s.close()
}

export function gatewayIp(): Promise<string | null> {
  return new Promise((r) => execFile('/sbin/route', ['-n', 'get', 'default'], { timeout: 5000 }, (_e, out) => r(out?.match(/gateway: ([\d.]+)/)?.[1] ?? null)))
}
/** `mac:` and the router's hardware address: the only way to know a router that has no certificate. */
export const hardwarePin = (ip: string): Promise<string | null> =>
  new Promise((r) => execFile('/usr/sbin/arp', ['-n', ip], { timeout: 3000 }, (_e, out) => { const m = out?.match(/ at ([0-9a-f:]{11,17}) on /i)?.[1]; r(m ? `mac:${m}` : null) }))
/** Changes when this machine joins another network. */
export const placeOf = (ip: string) => hardwarePin(ip)
/** Whether a saved login may go out by itself. A Mac can always check the router's address first, and `connect` does. */
export const certain = async (_r?: { id: string; host: string; family: string; pin: string | null; mac?: string | null }, _always?: boolean) => true
/** Told of every sign-in that worked. A Mac has nothing to remember, for the same reason. */
export const vouch = async (_id: string) => {}
/** What to compare a saved pin with when the router's address cannot be read now. Here that alone is suspicious. */
export const whenUnsure = (_pin?: string): string | null => null

// ---- talking to the router

export interface Sent {
  host: string; port: number; secure: boolean; path: string; method: string; headers: Record<string, string>; body?: string; timeoutMs: number
  /** The certificate this router showed before. `onPin` hears about the first one. */
  pin?: string
  onPin: (fingerprint: string) => void
}
export interface Got { status: number; headers: IncomingHttpHeaders; raw: Buffer }

/**
 * The last verified session per router and certificate. A home router needs over a second to agree on new keys and a few
 * milliseconds to pick up old ones, and it closes the connection after every answer.
 */
const sessions = new Map<string, Buffer>()

/** One request. The pin is checked before the body, which may carry the password, leaves this machine. */
export async function exchange(o: Sent): Promise<Got> {
  const key = `${o.host}:${o.port} ${o.pin}`
  const known = o.secure && o.pin ? sessions.get(key) : undefined
  if (!known) return attempt(o)
  let sent = false
  try {
    return await attempt(o, known, () => { sent = true })
  } catch (e) {
    // A router that chokes on an old session, after a restart for example, gets a clean start. Nothing had reached it yet.
    sessions.delete(key)
    if (sent || (e as RouterError).code === 'cert_changed') throw e
    return attempt(o)
  }
}

function attempt(o: Sent, known?: Buffer, onSent?: () => void): Promise<Got> {
  return new Promise((resolve, reject) => {
    const lib = o.secure ? https : http
    const req = lib.request(
      {
        host: o.host, port: o.port, path: o.path, method: o.method, headers: o.headers, agent: false, insecureHTTPParser: true,
        // Old routers, the ZTE H-series among them, never learned safe renegotiation, and Node hangs up on them unless told otherwise.
        ...(o.secure ? { rejectUnauthorized: false, minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0', secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT, session: known } : {}),
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, raw: Buffer.concat(chunks) }))
        res.on('error', reject)
      },
    )
    if (o.secure) {
      let pin: string | undefined, fresh: Buffer | undefined
      const keep = () => { if (pin && fresh) sessions.set(`${o.host}:${o.port} ${pin}`, fresh) }
      req.on('socket', (s) => {
        s.on('session', (x: Buffer) => { fresh = x; keep() })
        s.once('secureConnect', () => {
          const fp = (s as TLSSocket).getPeerCertificate().fingerprint256
          if (fp && !o.pin) o.onPin(fp)
          else if (fp && o.pin !== fp) req.destroy(new RouterError('cert_changed', 'The router certificate changed since the first connection.'))
          if (req.destroyed) return
          pin = fp ?? o.pin
          keep()
          onSent?.()
          req.end(o.body)
        })
      })
    } else {
      req.end(o.body)
    }
    const late = () => req.destroy(new RouterError('unreachable', `The router at ${o.host} did not answer in time.`))
    req.setTimeout(o.timeoutMs, late)
    // That one starts over with every byte. Everything else waits for this answer, so one that trickles in has an end as well.
    const cap = setTimeout(late, Math.max(60_000, o.timeoutMs))
    req.on('close', () => clearTimeout(cap))
    req.on('error', (e: NodeJS.ErrnoException) =>
      reject(e instanceof RouterError ? e : new RouterError('unreachable', `Can't reach the router at ${o.host}.`, { cause: e.code ?? e.message })))
  })
}

/** Milliseconds to open a connection to a server, or null when it does not answer. */
export function connectMs(ip: string): Promise<number | null> {
  return new Promise((resolve) => {
    const t = performance.now()
    const s = connect({ host: ip, port: 443, timeout: 1500 })
    const done = (v: number | null) => { s.destroy(); resolve(v) }
    s.on('connect', () => done(performance.now() - t)).on('error', () => done(null)).on('timeout', () => done(null))
  })
}

export const broadcast = (packet: Buffer, port: number, address: string) => new Promise<void>((resolve, reject) => {
  const s = createSocket('udp4')
  s.bind(() => { s.setBroadcast(true); s.send(packet, port, address, (e) => { s.close(); if (e) reject(e); else resolve() }) })
})

// ---- line and Wi-Fi tools

/** What `ping` prints. With `packet`, sends that many bytes unsplit. */
export const pingText = (host: string, count: number, packet?: number) =>
  sh('/sbin/ping', ['-n', '-q', '-c', String(count), '-i', '0.2', '-W', '1500', ...(packet ? ['-D', '-s', String(packet - 28)] : []), host], count * 1000 + 3000)

export async function hops(host: string): Promise<Hop[]> {
  const out = await sh('/usr/sbin/traceroute', ['-n', '-q', '1', '-w', '1', '-m', '20', host], 40_000)
  return out.split('\n').flatMap((l) => {
    const m = l.match(/^\s*(\d+)\s+(?:\*|([\d.]+)\s+([\d.]+) ms)/)
    return m ? [{ hop: Number(m[1]), ip: m[2] ?? null, ms: m[3] ? Number(m[3]) : null }] : []
  })
}

const WIDTH = [20, 20, 40, 80, 160]
const BAND = ['2.4', '2.4', '5', '6'] as const
export async function readSignal(): Promise<Omit<Signal, 'quality'> | null> {
  const r = await jxa<Record<string, string | number>>(`ObjC.import("CoreWLAN");var i=$.CWWiFiClient.sharedWiFiClient.interface,c=i.wlanChannel;
    JSON.stringify({rssi:+i.rssiValue,noise:+i.noiseMeasurement,tx:+i.transmitRate,ch:+c.channelNumber,b:+c.channelBand,w:+c.channelWidth})`, 5000)
  if (!r?.ch || !r.rssi) return null
  return { rssi: +r.rssi, noise: +r.noise!, linkMbps: +r.tx!, channel: +r.ch, band: BAND[+r.b!] ?? '5', widthMhz: WIDTH[+r.w!] ?? 20 }
}
export async function wifiScan(): Promise<Neighbor[]> {
  const rows = await jxa<number[][]>(`ObjC.import("CoreWLAN");var s=$.CWWiFiClient.sharedWiFiClient.interface.scanForNetworksWithNameError($(),$());
    JSON.stringify(s.allObjects.js.map(function(n){var c=n.wlanChannel;return [+c.channelNumber,+c.channelBand,+c.channelWidth,+n.rssiValue]}))`, 20_000)
  return (rows ?? []).map(([ch, b, w, rssi]) => ({ channel: ch!, band: BAND[b!] ?? '5', widthMhz: WIDTH[w!] ?? 20, rssi: rssi! }))
}

// ---- the owner

/** Touch ID (or the Mac password) through macOS itself: true only when the system says so. */
export function authenticate(reason: string): Promise<boolean> {
  const script = `ObjC.import('LocalAuthentication');ObjC.import('Foundation');
    function run(a){var c=$.LAContext.alloc.init,done=false,ok=false;
      c.evaluatePolicyLocalizedReasonReply(2,$(a[0]),function(s,e){ok=s;done=true});
      while(!done)$.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
      return ok?'yes':'no'}`
  return new Promise((r) => execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, reason], { timeout: 60_000 }, (e, out) => r(!e && out.trim() === 'yes')))
}

export interface Alert { title: string; body: string; url: string; tag: string }
/** argv, not string building: device names come from strangers' phones. */
export const showAlert = (a: Alert) => {
  execFile('/usr/bin/osascript', ['-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', a.title, a.body], { timeout: 5000 }, () => {})
}
