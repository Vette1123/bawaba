import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, RequestListener } from 'node:http'
import https from 'node:https'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { dataDir, db, logEvent, setting } from './db.ts'
import { RouterError } from './drivers/types.ts'
import { phoneMacs, session } from './session.ts'

/**
 * Bawaba on the owner's phone. Off until they turn it on. The Mac app itself stays on localhost; this adds an
 * HTTPS port on the home network where every request needs the secret a phone got by pairing.
 */
db.exec(`CREATE TABLE IF NOT EXISTS phones (id INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, mac TEXT, paired INTEGER NOT NULL, last_seen INTEGER NOT NULL)`)
export interface Phone { id: number; name: string; mac: string | null; paired: number; last_seen: number }
export interface Caller { phone?: number; mac?: string }

const PORT = Number(process.env.PORT ?? 4455) + 2
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const phones = () => db.prepare('SELECT id, name, mac, paired, last_seen FROM phones ORDER BY last_seen DESC').all() as unknown as Phone[]
const syncMacs = () => { phoneMacs.clear(); for (const p of phones()) if (p.mac) phoneMacs.add(p.mac) }
syncMacs()

// ---- pairing: one code, ten minutes, five tries, one phone

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no I, O, 0 or 1
let pairing: { code: string; until: number; misses: number } | null = null
export function newCode(now = Date.now()) {
  pairing = { code: Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(''), until: now + 10 * 60_000, misses: 0 }
  return { code: pairing.code, until: pairing.until }
}
export function pair(code: string, name: string, now = Date.now()): string {
  const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!pairing || pairing.until < now || sha(typed) !== sha(pairing.code)) {
    if (pairing && ++pairing.misses >= 5) pairing = null
    throw new RouterError('bad_code', 'That code is wrong or too old. Get a new one on the Mac.')
  }
  pairing = null
  const token = randomBytes(32).toString('hex')
  db.prepare('INSERT INTO phones (name, hash, paired, last_seen) VALUES (?, ?, ?, ?)').run(name.trim().slice(0, 40) || 'Phone', sha(token), now, now)
  logEvent(session.router?.id ?? null, 'phone_paired', { name })
  return token
}
/** An iPhone gives the installed app its own empty cookies. Safari hands its place over with a key that works once. */
const moves = new Map<string, { id: number; until: number }>()
export function newMove(id: number, now = Date.now()) {
  for (const [k, m] of moves) if (m.until < now) moves.delete(k)
  const key = randomBytes(16).toString('hex')
  moves.set(sha(key), { id, until: now + 86_400_000 })
  return { key }
}
export function move(key: string, now = Date.now()): string {
  const m = moves.get(sha(key))
  moves.delete(sha(key))
  const token = randomBytes(32).toString('hex')
  if (!m || m.until < now || !db.prepare('UPDATE phones SET hash = ?, last_seen = ? WHERE id = ?').run(sha(token), now, m.id).changes) {
    throw new RouterError('bad_code', 'That code is wrong or too old. Get a new one on the Mac.')
  }
  return token
}
export function unpair(id: number) {
  db.prepare('DELETE FROM pushes WHERE phone = ?').run(id)
  db.prepare('DELETE FROM phones WHERE id = ?').run(id)
  syncMacs()
  for (const s of live.get(id) ?? []) s()
  live.delete(id)
}
/** Open streams per phone, so unpairing one cuts it off at once. */
const live = new Map<number, Set<() => void>>()
export function track(id: number, close: () => void) {
  if (!live.has(id)) live.set(id, new Set())
  live.get(id)!.add(close)
  return () => { live.get(id)?.delete(close) }
}

export const COOKIE = 'bawaba'
const localIp = (req: IncomingMessage) => req.socket.remoteAddress?.replace(/^::ffff:/, '') ?? ''
export const isHomeAddress = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.|fe80:|f[cd][0-9a-f]{2}:|::1$)/i.test(ip)
export function whoIs(req: IncomingMessage): Caller | null {
  const token = req.headers.cookie?.match(/(?:^|;\s*)bawaba=([0-9a-f]{64})(?:;|$)/)?.[1]
  const p = token && (db.prepare('SELECT id, mac, last_seen FROM phones WHERE hash = ?').get(sha(token)) as Phone | undefined)
  if (!p) return null
  const ip = localIp(req)
  const mac = session.snapshot?.devices.find((d) => d.online && d.ip === ip && !d.isSelf)?.mac ?? p.mac
  if (mac !== p.mac || Date.now() - p.last_seen > 60_000) {
    db.prepare('UPDATE phones SET mac = ?, last_seen = ? WHERE id = ?').run(mac, Date.now(), p.id)
    syncMacs()
  }
  return { phone: p.id, ...(mac ? { mac } : {}) }
}

// ---- certificate: phones install web apps only from HTTPS they trust

const file = (n: string) => join(dataDir, n)
export const CA_FILE = file('phone-ca.crt')
const ssl = (...a: string[]) => execFileSync('/usr/bin/openssl', a, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 })
const newKey = (path: string) => { ssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', path); chmodSync(path, 0o600) }

export function lanIp(): string | null {
  const mine = Object.values(networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4' && isHomeAddress(i.address)).map((i) => i!.address)
  const net = session.router?.host.replace(/\d+$/, '')
  return mine.find((a) => net && a.startsWith(net)) ?? mine.find((a) => a.startsWith('192.168.')) ?? mine[0] ?? null
}
let bonjour = ''
/** A certificate's title holds 64 characters, and a Mac's name can be longer. The full name is in subjectAltName. */
export const certName = (name: string) => name.slice(0, 64)
export const localName = () => (bonjour ||= `${execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 5000 }).toString().trim().toLowerCase()}.local`)

/** An authority that can only vouch for home addresses, and a certificate for this Mac signed by it. */
export function certificate(ip: string | null, name = localName()): { key: Buffer; cert: Buffer } {
  const caKey = file('phone-ca.key'), key = file('phone.key'), crt = file('phone.crt'), conf = file('phone.cnf')
  if (!existsSync(CA_FILE)) {
    newKey(caKey)
    writeFileSync(conf, `[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ca\n[dn]\nCN=${certName(`Bawaba (${name})`)}\n[ca]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\nnameConstraints=critical,permitted;DNS:local,permitted;IP:192.168.0.0/255.255.0.0,permitted;IP:10.0.0.0/255.0.0.0,permitted;IP:172.16.0.0/255.240.0.0\n`)
    ssl('req', '-new', '-x509', '-sha256', '-days', '3650', '-key', caKey, '-config', conf, '-out', CA_FILE)
  }
  const names = `DNS:${name}${ip ? `,IP:${ip}` : ''}`
  const made = setting.get<{ names: string; at: number }>('phoneCert', { names: '', at: 0 })
  if (made.names !== names || Date.now() - made.at > 300 * 86_400_000 || !existsSync(crt)) {
    if (!existsSync(key)) newKey(key)
    writeFileSync(conf, `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=${certName(name)}\n[leaf]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=${names}\n`)
    ssl('req', '-new', '-sha256', '-key', key, '-config', conf, '-out', file('phone.csr'))
    ssl('x509', '-req', '-sha256', '-days', '390', '-in', file('phone.csr'), '-CA', CA_FILE, '-CAkey', caKey, '-set_serial', `0x${randomBytes(12).toString('hex')}`, '-extfile', conf, '-extensions', 'leaf', '-out', crt)
    setting.set('phoneCert', { names, at: Date.now() })
  }
  return { key: readFileSync(key), cert: Buffer.concat([readFileSync(crt), readFileSync(CA_FILE)]) }
}

// ---- the port

let server: https.Server | null = null
/** Only the app itself opens the port, not the other programs that read this file. */
let mine = false
let servedIp: string | null = null
let onRequest: RequestListener = (_req, res) => { res.writeHead(503).end() }
export const phoneOn = () => setting.get('phone', false)
/** The name this Mac has on the owner's own VPN, when `tailscale serve` forwards it here. */
export let tailName: string | null = null
export const phoneHosts = () => new Set([`${localName()}:${PORT}`, `${servedIp}:${PORT}`])

function findTailscale() {
  execFile('/Applications/Tailscale.app/Contents/MacOS/Tailscale', ['status', '--json'], { timeout: 5000 }, (_e, out) => {
    try { tailName = (JSON.parse(out) as { Self?: { DNSName?: string } }).Self?.DNSName?.replace(/\.$/, '').toLowerCase() || null } catch { tailName = null }
  })
}
export function startPhone(handler?: RequestListener) {
  if (handler) { onRequest = handler; mine = true }
  if (!phoneOn() || server) return
  findTailscale()
  const ip = lanIp()
  server = https.createServer(certificate(ip), (req, res) => onRequest(req, res))
  servedIp = ip
  server.on('connection', (s) => { if (!isHomeAddress(s.remoteAddress?.replace(/^::ffff:/, '') ?? '')) s.destroy() })
  server.on('error', (e) => { console.error('phone access:', e.message); server = null })
  server.listen(PORT, '0.0.0.0')
}
export function setPhone(on: boolean) {
  setting.set('phone', on)
  // Without a certificate there is no port, and leaving the switch on would say there is.
  if (on) try { return startPhone() } catch (e) { setting.set('phone', false); throw e }
  server?.close(); server?.closeAllConnections(); server = null; tailName = null; pairing = null
}
/** The router may hand this Mac a new address, and a port that could not open when Bawaba started gets another try. */
setInterval(() => {
  if (mine && phoneOn() && !server) try { startPhone() } catch (e) { console.error('phone access:', (e as Error).message) }
  const ip = server && lanIp()
  if (!server || !ip || ip === servedIp) return
  try { server.setSecureContext(certificate(ip)); servedIp = ip } catch (e) { console.error('phone access:', (e as Error).message) }
}, 60_000).unref()

export const phoneState = () => ({
  on: phoneOn(), name: `https://${localName()}:${PORT}`, ip: servedIp ? `https://${servedIp}:${PORT}` : null, tail: tailName ? `https://${tailName}` : null, port: PORT - 2, phones: phones(),
})
