import { useSyncExternalStore } from 'react'
import type { Snapshot } from './api.ts'

/** Recent line speeds, kept outside React so the trail survives moving between pages. */
let trail: { at: number; rx: number; tx: number }[] = []
const subs = new Set<() => void>()
export function track(s: Snapshot | null) {
  if (!s) trail = []
  else if (s.wan?.rxBps !== undefined && s.at !== trail.at(-1)?.at) trail = [...trail.slice(-59), { at: s.at, rx: s.wan.rxBps, tx: s.wan.txBps ?? 0 }]
  else return
  for (const f of subs) f()
}
export const useTrail = () => useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, () => trail)
