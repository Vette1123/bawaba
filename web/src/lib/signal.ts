import type { LineStats } from './api.ts'

/** 0 to 100. How clean the signal is decides speed more than how strong it is, so that counts for more. */
export function signalScore(l: Pick<LineStats, 'rsrpDbm' | 'sinrDb' | 'bars'> | undefined): number | null {
  const part = (v: number | undefined, lo: number, hi: number) => (v === undefined ? null : Math.max(0, Math.min(1, (v - lo) / (hi - lo))))
  const strong = part(l?.rsrpDbm, -120, -80), clear = part(l?.sinrDb, -5, 20)
  const x = strong !== null && clear !== null ? strong * 0.4 + clear * 0.6 : strong ?? clear ?? part(l?.bars, 0, 5)
  return x === null ? null : Math.round(x * 100)
}
export const signalGrade = (score: number) => (score >= 70 ? 'great' : score >= 45 ? 'good' : score >= 25 ? 'fair' : 'weak')
