import { loadFont } from '@remotion/fonts'
import type { CSSProperties, ReactNode } from 'react'
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from 'remotion'
import { BARS, crest, fillPct } from '../../web/src/lib/gate.ts'

void loadFont({ family: 'Alexandria', url: staticFile('alexandria-latin-wght-normal.woff2'), weight: '100 900' })
void loadFont({ family: 'Alexandria Arabic', url: staticFile('alexandria-arabic-wght-normal.woff2'), weight: '100 900' })
export const FONT = 'Alexandria, "Alexandria Arabic"'

export const C = {
  door: 'oklch(0.18 0.024 168)', wall: 'oklch(0.205 0.026 168)', card: 'oklch(0.24 0.029 168)', raise: 'oklch(0.31 0.032 168)', line: 'oklch(0.345 0.032 168)',
  text: 'oklch(0.95 0.014 108)', soft: 'oklch(0.755 0.026 150)', brass: 'oklch(0.81 0.1 84)', ink: 'oklch(0.23 0.035 80)', jade: 'oklch(0.5 0.05 165)', good: 'oklch(0.8 0.115 158)', warn: 'oklch(0.79 0.125 62)', bad: 'oklch(0.76 0.15 28)',
  stone: 'oklch(0.955 0.008 155)', green: 'oklch(0.29 0.045 166)', dayBrass: 'oklch(0.55 0.098 74)', dayText: 'oklch(0.26 0.03 168)',
}
export const OUT = Easing.bezier(0.23, 1, 0.32, 1)
export const MOVE = Easing.bezier(0.77, 0, 0.175, 1)
/** 0 to 1 between two frames, held at both ends. */
export const ramp = (f: number, from: number, length: number, easing = OUT) => interpolate(f, [from, from + length], [0, 1], { easing, extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
export const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Enters by settling upwards, leaves faster than it came. */
export function Rise({ at = 0, out, y = 34, style, children }: { at?: number; out?: number; y?: number; style?: CSSProperties; children: ReactNode }) {
  const f = useCurrentFrame()
  const t = ramp(f, at, 42), o = out === undefined ? 0 : ramp(f, out, 18, Easing.in(Easing.quad))
  return <div style={{ ...style, opacity: t * (1 - o), transform: `translateY(${(1 - t) * y - o * 26}px)` }}>{children}</div>
}

/** The room every scene happens in: a wall with the outline of a stepped Cairo doorway. */
export function Wall({ day }: { day?: boolean }) {
  const f = useCurrentFrame()
  const line = day ? 'oklch(0.55 0.098 74 / 0.22)' : 'oklch(0.81 0.1 84 / 0.12)'
  const steps = [[760, 1080], [1060, 960], [1360, 840], [1660, 720], [1960, 600]] as const
  return (
    <AbsoluteFill style={{ background: day ? C.stone : `radial-gradient(1200px 760px at 50% 34%, oklch(0.255 0.034 168), ${C.door})` }}>
      <AbsoluteFill style={{ transform: `scale(${1.02 + f * 0.00012})`, transformOrigin: '50% 100%' }}>
        {steps.map(([w, h]) => <div key={w} style={{ position: 'absolute', bottom: -2, left: 960 - w / 2, width: w, height: h, border: `1.5px solid ${line}` }} />)}
      </AbsoluteFill>
    </AbsoluteFill>
  )
}

const NOISE = Array.from({ length: BARS }, (_, i) => { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x) })
export const OUTAGE = new Set([5, 28, 29])
export const FILLS = NOISE.map((n, i) => 0.84 + n * 0.1 - (i > 25 && i < 36 ? 0.2 : 0))
const HATCH = `repeating-linear-gradient(-45deg, ${C.bad} 0 0.32em, color-mix(in oklch, ${C.bad}, transparent 65%) 0.32em 0.56em)`

/** The gate exactly as the app draws it, at any size, so it can fly into the app window and land on the real one. */
export function Gate({ x, base, w, h, rise, lit, focus }: { x: number; base: number; w: number; h: number; rise: (i: number) => number; lit?: number; focus?: number }) {
  const gap = (3 / 1020) * w, bar = (w - gap * (BARS - 1)) / BARS, k = w / 1020
  return (
    <>
      {FILLS.map((fill, i) => {
        const t = rise(i), out = OUTAGE.has(i)
        return (
          <div key={i} style={{ position: 'absolute', left: x + i * (bar + gap), top: base - (h * crest(i)) / 100, width: bar, height: (h * crest(i)) / 100, transform: `scaleY(${t})`, transformOrigin: 'bottom', borderTop: `${2 * k}px solid ${focus === i ? C.text : 'oklch(0.81 0.1 84 / 0.6)'}`, background: focus === i ? 'oklch(0.95 0.014 108 / 0.16)' : 'oklch(0.95 0.014 108 / 0.07)', boxSizing: 'border-box' }}>
            <div style={{ position: 'absolute', insetInline: 0, bottom: 0, height: out ? '100%' : `${mix(fillPct(i, fill), 100, lit ?? 0)}%`, background: out && !lit ? HATCH : C.brass, fontSize: 12.5 * k }} />
          </div>
        )
      })}
      <div style={{ position: 'absolute', left: x, top: base, width: w * rise(24), height: 4 * k, borderBlock: `${k}px solid oklch(0.81 0.1 84 / 0.55)`, marginInline: (w * (1 - rise(24))) / 2, boxSizing: 'border-box' }} />
    </>
  )
}

/** Gate bars close over the picture and open on the next one. */
export function Shutters({ at, tone = C.green, edge = C.brass }: { at: number; tone?: string; edge?: string }) {
  const f = useCurrentFrame()
  if (f < at - 34 || f > at + 40) return null
  const n = 24, w = 1920 / n
  return (
    <AbsoluteFill>
      {Array.from({ length: n }, (_, i) => {
        const wait = Math.abs(i - (n - 1) / 2) * 0.8
        const shut = ramp(f, at - 34 + wait, 24, MOVE), open = ramp(f, at + 2 + wait, 26, MOVE)
        return <div key={i} style={{ position: 'absolute', left: i * w - 0.5, width: w + 1, top: 0, height: 1080, background: tone, borderTop: `5px solid ${edge}`, borderBottom: `5px solid ${edge}`, boxSizing: 'border-box', transform: `translateY(${(1 - shut) * 102 - open * 102}%)` }} />
      })}
    </AbsoluteFill>
  )
}

export function Window({ src, x, y, w, style, children }: { src: string; x: number; y: number; w: number; style?: CSSProperties; children?: ReactNode }) {
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: w, height: (w * 900) / 1440, borderRadius: 14, overflow: 'hidden', boxShadow: '0 0 0 1.5px oklch(0.81 0.1 84 / 0.35), 0 60px 120px oklch(0.08 0.02 168 / 0.6)', ...style }}>
      <Img src={staticFile(src)} style={{ width: '100%', display: 'block' }} />
      {children}
    </div>
  )
}

export const Head = ({ children, sub, at = 0, out, size = 84, style }: { children: ReactNode; sub?: ReactNode; at?: number; out?: number; size?: number; style?: CSSProperties }) => (
  <div style={style}>
    <Rise at={at} out={out}><h1 style={{ margin: 0, fontSize: size, lineHeight: 1.1, fontWeight: 560, letterSpacing: '-0.02em', textWrap: 'balance' }}>{children}</h1></Rise>
    {sub && <Rise at={at + 10} out={out}><p style={{ margin: '26px 0 0', fontSize: 34, lineHeight: 1.45, color: C.soft, fontWeight: 380, textWrap: 'balance' }}>{sub}</p></Rise>}
  </div>
)

export const Mark = ({ size, draw = 1, color = C.brass }: { size: number; draw?: number; color?: string }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} fill="none" stroke={color} strokeWidth="2">
    {['M3 29V13h4V8h5V3h8v5h5v5h4v16', 'M11 29V15', 'M16 29V9', 'M21 29V15', 'M1 29h30'].map((d) => <path key={d} d={d} pathLength={1} strokeDasharray={1} strokeDashoffset={1 - draw} />)}
  </svg>
)

export const Check = ({ size = 30, color = C.good }: { size?: number; color?: string }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
