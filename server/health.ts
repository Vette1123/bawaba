import { db, logEvent } from './db.ts'
import { everyPoll, gatewayIp, session } from './session.ts'
import { notify } from './notify.ts'
import { ping } from './tools/net.ts'

db.exec('CREATE TABLE IF NOT EXISTS health (at INTEGER PRIMARY KEY, gw REAL, net REAL, loss REAL NOT NULL)')

/** One quality sample a minute, and a dated record of every outage: the evidence a call to 111 needs. */
let next = 0
let down = db.prepare("SELECT at, kind FROM events WHERE kind IN ('internet_down', 'internet_up') ORDER BY id DESC LIMIT 1").get() as { at: number; kind: string } | undefined
let misses = 0

everyPoll(async () => {
  if (Date.now() < next) return
  next = Date.now() + 55_000
  const host = session.router?.host ?? (await gatewayIp())
  if (!host) return
  const [gw, net] = await Promise.all([ping(host, 3), ping('1.1.1.1', 3)])
  if (gw.lossPct === 100) return // this Mac is off the network; that says nothing about the line
  const now = Date.now()
  db.prepare('INSERT OR REPLACE INTO health VALUES (?, ?, ?, ?)').run(now, gw.avgMs, net.avgMs, net.lossPct)
  db.prepare('DELETE FROM health WHERE at < ?').run(now - 60 * 86_400_000)
  misses = net.lossPct === 100 ? misses + 1 : 0
  const isDown = down?.kind === 'internet_down'
  if (misses >= 2 && !isDown) {
    logEvent(session.router?.id ?? null, 'internet_down', {})
    down = { at: now, kind: 'internet_down' }
  } else if (misses === 0 && isDown) {
    const minutes = Math.max(1, Math.round((now - down!.at) / 60_000))
    logEvent(session.router?.id ?? null, 'internet_up', { minutes })
    notify('internet', { minutes })
    down = { at: now, kind: 'internet_up' }
  }
})

/** node:sqlite binds every JS number as REAL, so the division needs the cast or no two samples share a bucket. */
export function healthHistory(hours: number) {
  const since = Date.now() - hours * 3_600_000
  const bucket = Math.max(60_000, (hours * 3_600_000) / 240)
  return {
    points: db.prepare('SELECT CAST(at / ? AS INTEGER) * ? AS at, avg(gw) AS gw, avg(net) AS net, avg(loss) AS loss FROM health WHERE at > ? GROUP BY CAST(at / ? AS INTEGER) ORDER BY 1').all(Math.round(bucket), Math.round(bucket), since, Math.round(bucket)),
    outages: (db.prepare("SELECT at, data FROM events WHERE kind = 'internet_up' AND at > ? ORDER BY id DESC").all(since) as { at: number; data: string }[])
      .map((e) => ({ at: e.at, minutes: JSON.parse(e.data).minutes as number })),
  }
}
