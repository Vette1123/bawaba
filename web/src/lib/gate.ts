import type { Health } from './api.ts'

export const BARS = 48
export const BAR_MS = 30 * 60_000
export interface Bar { from: number; ms: number | null; loss: number; outageMin: number; state: 'none' | 'good' | 'slow' | 'outage'; fill: number }

/** The line's last 24 hours as 48 bars. Fill is how quickly it answered; an outage of a few minutes marks its bar. */
export function toBars({ points, outages }: Health, now: number): Bar[] {
  const start = Math.floor(now / BAR_MS) * BAR_MS - (BARS - 1) * BAR_MS
  return Array.from({ length: BARS }, (_, i) => {
    const from = start + i * BAR_MS, to = from + BAR_MS
    const inside = points.filter((p) => p.at >= from && p.at < to)
    const times = inside.flatMap((p) => (p.net === null ? [] : [p.net]))
    const ms = times.length ? times.reduce((a, b) => a + b, 0) / times.length : null
    const loss = inside.length ? inside.reduce((a, p) => a + p.loss, 0) / inside.length : 0
    const outageMin = outages.reduce((n, o) => n + Math.max(0, Math.min(o.at, to) - Math.max(o.at - o.minutes * 60_000, from)), 0) / 60_000
    const speed = ms === null ? 0 : Math.max(0.12, Math.min(1, 1 - (ms - 25) / 200))
    const fill = Math.max(0.12, speed * (1 - loss / 100))
    // Lost answers alone are a slow line. It is an outage when nothing answered, or when one was counted.
    const state = outageMin >= 2 || (inside.length && ms === null) ? 'outage' : !inside.length ? 'none' : fill < 0.5 ? 'slow' : 'good'
    return { from, ms, loss, outageMin, state, fill }
  })
}

/** Stepped Deco outline, in % of the height: three bars to a step, tallest in the middle. */
export const crest = (i: number) => 70 + Math.floor(Math.min(i, BARS - 1 - i) / 3) * (30 / 7)
/** Every bar is drawn on the lowest step's scale, so equal readings are equally tall under any crest. */
export const fillPct = (i: number, fill: number) => (fill * crest(0) * 100) / crest(i)

export type LineState = 'excellent' | 'slow' | 'down' | 'starting'
export function lineState({ points }: Health): LineState {
  const recent = points.slice(-3)
  if (!recent.length) return 'starting'
  if (recent.at(-1)!.loss >= 99) return 'down'
  const nets = points.flatMap((p) => (p.net === null ? [] : [p.net])).sort((a, b) => a - b)
  if (nets.length < 10) return 'starting'
  const typical = nets[Math.floor(nets.length / 2)]!
  const now = recent.reduce((n, p) => n + (p.net ?? 0), 0) / recent.length
  return now > typical * 1.8 && now - typical > 25 ? 'slow' : 'excellent'
}
export const typicalMs = ({ points }: Health) => {
  const nets = points.flatMap((p) => (p.net === null ? [] : [p.net])).sort((a, b) => a - b)
  return nets.length ? nets[Math.floor(nets.length / 2)]! : null
}
