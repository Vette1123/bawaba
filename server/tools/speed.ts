import { median } from './dns.ts'
import { ping } from './net.ts'

export interface SpeedResult {
  at: number; downMbps: number; upMbps: number; idleMs: number | null; jitterMs: number | null
  loadedMs: number | null; grade: string | null; usedMb: number
}
type Progress = (p: { phase: 'latency' | 'download' | 'upload'; mbps?: number }) => void

/** How much latency grows while the line is busy: the lag felt in calls and games when someone downloads. */
export function bloatGrade(idle: number | null, loaded: number | null): string | null {
  if (idle === null || loaded === null) return null
  const d = loaded - idle
  return d < 5 ? 'A+' : d < 30 ? 'A' : d < 60 ? 'B' : d < 200 ? 'C' : d < 400 ? 'D' : 'F'
}

const HOST = 'https://speed.cloudflare.com'
/** WE plans have a monthly quota, so the test stops at a time or a data cap, whichever comes first. */
const LIMIT = { ms: 7000, down: 60e6, up: 15e6 }

async function transfer(kind: 'download' | 'upload', on: Progress): Promise<{ mbps: number; bytes: number }> {
  const stop = AbortSignal.timeout(LIMIT.ms)
  const cap = kind === 'download' ? LIMIT.down : LIMIT.up
  const start = performance.now()
  const marks: [number, number][] = [[start, 0]]
  let bytes = 0
  const add = (n: number) => { bytes += n; marks.push([performance.now(), bytes]) }
  const tick = setInterval(() => on({ phase: kind, mbps: rate(marks, 1000) }), 250)
  const worker = async () => {
    while (!stop.aborted && bytes < cap) {
      if (kind === 'download') {
        const r = await fetch(`${HOST}/__down?bytes=${cap / 4}`, { signal: stop })
        if (!r.ok || !r.body) throw new Error(`speed server answered ${r.status}`)
        const body = r.body.getReader()
        for (let c = await body.read(); !c.done; c = await body.read()) { add(c.value.length); if (bytes >= cap) { await body.cancel(); break } }
      } else {
        const r = await fetch(`${HOST}/__up`, { method: 'POST', body: new Uint8Array(256_000), signal: stop })
        if (!r.ok) throw new Error(`speed server answered ${r.status}`)
        add(256_000)
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 4 }, worker))
  clearInterval(tick)
  const failed = results.find((r) => r.status === 'rejected' && !stop.aborted)
  if (failed && bytes === 0) throw (failed as PromiseRejectedResult).reason
  // Skip the first second: connections are still speeding up.
  return { mbps: rate(marks, Math.max(1000, performance.now() - start - 1000)), bytes }
}

export function rate(marks: [number, number][], windowMs: number): number {
  const [t1, b1] = marks.at(-1)!
  const from = marks.findLast(([t]) => t <= t1 - windowMs) ?? marks[0]!
  const secs = (t1 - from[0]) / 1000
  return secs > 0 ? ((b1 - from[1]) * 8) / secs / 1e6 : 0
}

export async function speedTest(on: Progress): Promise<SpeedResult> {
  on({ phase: 'latency' })
  const idle = await ping('1.1.1.1', 8)
  const loadedPings: number[] = []
  let busy = true
  const probe = (async () => { while (busy) { const p = await ping('1.1.1.1', 3); if (p.avgMs !== null) loadedPings.push(p.avgMs) } })()
  try {
    const down = await transfer('download', on)
    const up = await transfer('upload', on)
    busy = false
    await probe
    const loaded = median(loadedPings)
    const round = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10)
    return {
      at: Date.now(), downMbps: round(down.mbps)!, upMbps: round(up.mbps)!, idleMs: round(idle.avgMs), jitterMs: round(idle.jitterMs),
      loadedMs: round(loaded), grade: bloatGrade(idle.avgMs, loaded), usedMb: Math.round((down.bytes + up.bytes) / 1e6),
    }
  } finally {
    busy = false
  }
}
