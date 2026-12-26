import { db, logEvent, prune } from './db.ts'
import { everyPoll, gatewayIp, session } from './session.ts'
import { notify } from './notify.ts'
import { ping } from './tools/net.ts'

/** One quality sample a minute, and a dated record of every outage: the evidence a call to 111 needs. */
let next = 0, pruned = 0
let misses = { router: null as string | null, n: 0 }
const lastOutage = (router: string | null) => db.prepare("SELECT at, kind FROM events WHERE router IS ? AND kind IN ('internet_down', 'internet_up') ORDER BY id DESC LIMIT 1").get(router) as { at: number; kind: string } | undefined

/** A line can stall for two or three seconds, which is no outage. A reading stands on screen for a minute, so silence is asked again. */
export async function lineNow(ask = () => ping('1.1.1.1', 3), waitMs = 3000) {
  const first = await ask()
  if (first.lossPct < 100) return first
  await new Promise((r) => setTimeout(r, waitMs))
  return ask()
}

everyPoll(async () => {
  if (Date.now() < next) return
  next = Date.now() + 55_000
  if (Date.now() - pruned > 86_400_000) { prune(); pruned = Date.now() } // Bawaba stays open for months
  const id = session.router?.id ?? null, host = session.router?.host ?? (await gatewayIp())
  if (!host) return
  const [gw, net] = await Promise.all([ping(host, 3), lineNow()])
  if (gw.lossPct === 100) return // this Mac is off the network; that says nothing about the line
  if ((session.router?.id ?? null) !== id) return // another router was chosen meanwhile
  sample(id, { gw: gw.avgMs, net: net.avgMs, loss: net.lossPct })
})

/** Keeps one sample of this router's line, and notes when its internet went or came back. */
export function sample(router: string | null, s: { gw: number | null; net: number | null; loss: number }, now = Date.now()) {
  const last = (db.prepare('SELECT max(at) AS at FROM health WHERE router IS ?').get(router) as { at: number | null }).at ?? now
  db.prepare('INSERT OR REPLACE INTO health (router, at, gw, net, loss) VALUES (?, ?, ?, ?, ?)').run(router, now, s.gw, s.net, s.loss)
  if (s.loss < 100 || misses.router !== router) misses = { router, n: 0 }
  if (s.loss === 100) misses.n++
  const down = lastOutage(router), isDown = down?.kind === 'internet_down'
  if (misses.n >= 2 && !isDown) logEvent(router, 'internet_down', {}, now)
  else if (misses.n === 0 && isDown) {
    // Nobody watched since the last sample, on another network or with Bawaba closed: the outage is known to have lasted until then.
    const minutes = Math.max(1, Math.round(((now - last > 10 * 60_000 ? last : now) - down!.at) / 60_000))
    logEvent(router, 'internet_up', { minutes }, now)
    notify('internet', { minutes })
  }
}

/** node:sqlite binds every JS number as REAL, so the division needs the cast or no two samples share a bucket. */
export function healthHistory(hours: number) {
  const router = session.router?.id ?? null
  const since = Date.now() - hours * 3_600_000
  const bucket = Math.max(60_000, (hours * 3_600_000) / 240)
  // One that is not over yet counts too, up to the last look at the line.
  const open = lastOutage(router), seen = (db.prepare('SELECT max(at) AS at FROM health WHERE router IS ?').get(router) as { at: number | null }).at
  const going: { at: number; minutes: number; going?: true }[] = open?.kind === 'internet_down' && seen && seen > since ? [{ at: seen, minutes: Math.max(1, Math.round((seen - open.at) / 60_000)), going: true }] : []
  return {
    points: db.prepare('SELECT CAST(at / ? AS INTEGER) * ? AS at, avg(gw) AS gw, avg(net) AS net, avg(loss) AS loss FROM health WHERE router IS ? AND at > ? GROUP BY CAST(at / ? AS INTEGER) ORDER BY 1').all(Math.round(bucket), Math.round(bucket), router, since, Math.round(bucket)),
    outages: going.concat((db.prepare("SELECT at, data FROM events WHERE router IS ? AND kind = 'internet_up' AND at > ? ORDER BY id DESC").all(router, since) as { at: number; data: string }[])
      .map((e) => ({ at: e.at, minutes: JSON.parse(e.data).minutes as number }))),
  }
}
