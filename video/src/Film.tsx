import type { ReactNode } from 'react'
import { AbsoluteFill, Img, Sequence, staticFile, useCurrentFrame } from 'remotion'
import { C, Check, FONT, Gate, Head, Mark, mix, MOVE, ramp, Rise, Shutters, Wall, Window } from './kit'

/** The gate rises, then flies into the app window and lands on the real one. */
function Opening() {
  const f = useCurrentFrame()
  const go = ramp(f, 178, 66, MOVE)
  const win = { x: 210, y: 196, w: 1500 }, s = win.w / 1440
  const drift = ramp(f, 240, 300, (x) => x) * 0.035
  const g = { x: mix(260, win.x + 326.4 * s, go), base: mix(980, win.y + 348 * s, go), w: mix(1400, 1020 * s, go), h: mix(500, 240 * s, go) }
  const focus = f > 300 ? Math.round(mix(12, 29, ramp(f, 300, 120, MOVE))) : undefined
  const bubble = ramp(f, 392, 24)
  return (
    <AbsoluteFill>
      <div style={{ position: 'absolute', insetInline: 0, top: 128, textAlign: 'center' }}>
        <Rise at={30} out={170}><div style={{ fontSize: 148, fontWeight: 600, lineHeight: 1.15, letterSpacing: '-0.025em' }}>Bawaba <span dir="rtl" style={{ color: C.brass, letterSpacing: 0 }}>بوابة</span></div></Rise>
        <Rise at={44} out={170}><div style={{ fontSize: 40, color: C.soft, marginTop: 8 }}>A doorman for your home router</div></Rise>
      </div>
      <div style={{ position: 'absolute', insetInline: 0, top: 74, textAlign: 'center' }}><Head at={236} size={62}>See the last 24 hours of your line</Head></div>
      <AbsoluteFill style={{ transform: `scale(${1 + drift})`, transformOrigin: '50% 40%' }}>
        <Window src="home.png" x={win.x} y={win.y} w={win.w} style={{ opacity: ramp(f, 206, 40) }}>
          <div style={{ position: 'absolute', left: 324 * s, top: 104 * s, width: 1026 * s, height: 250 * s, background: C.wall }} />
        </Window>
        <Gate {...g} rise={(i) => ramp(f, 6 + Math.abs(i - 23.5) * 1.5, 62)} focus={focus} />
        {focus !== undefined && bubble > 0 && (
          <div style={{ position: 'absolute', left: g.x + ((29 + 0.5) / 48) * g.w - 190, top: g.base - g.h - 92, width: 380, padding: '16px 0', borderRadius: 10, background: C.text, color: C.ink, textAlign: 'center', fontSize: 27, fontWeight: 520, opacity: bubble, transform: `translateY(${(1 - bubble) * 14}px)` }}>22:30, outage, 14 minutes</div>
        )}
      </AbsoluteFill>
    </AbsoluteFill>
  )
}

const DNS = [['Cloudflare', '1.1.1.1', 123], ['Google', '8.8.8.8', 98], ['Router default', '192.168.1.1', 67], ['Quad9', '9.9.9.9', 142], ['Gcore', '95.85.95.85', 92], ['WE', '163.121.128.134', 73]] as const
const RANK = [...DNS].sort((a, b) => a[2] - b[2])

/** One frame is one millisecond: whoever answers first stops first. */
function Dns() {
  const f = useCurrentFrame()
  const clock = Math.max(0, f - 62), sort = ramp(f, 222, 46, MOVE)
  return (
    <AbsoluteFill>
      <Head at={14} style={{ position: 'absolute', left: 150, top: 104 }} sub="Timed from your home, on your line.">Race every DNS</Head>
      {DNS.map(([name, ip, ms], i) => {
        const rank = RANK.findIndex((r) => r[0] === name), first = rank === 0
        const y = 388 + mix(i, rank, sort) * 104, t = ramp(f, 28 + i * 4, 40)
        const now = Math.min(ms, clock), won = first ? ramp(f, 62 + ms, 22) : 0
        return (
          <div key={name} style={{ position: 'absolute', left: 150, right: 150, top: y, height: 80, display: 'grid', gridTemplateColumns: '430px 1fr 190px', alignItems: 'center', opacity: t, transform: `translateY(${(1 - t) * 24}px)`, zIndex: first ? 1 : 0 }}>
            <div><div style={{ fontSize: 33, fontWeight: 540, color: first && won ? C.brass : C.text }}>{name}</div><div style={{ fontSize: 23, color: C.soft }}>{ip}</div></div>
            <div style={{ height: 34, background: 'oklch(0.31 0.032 168 / 0.6)', position: 'relative' }}>
              <div style={{ position: 'absolute', insetBlock: 0, left: 0, width: `${(now / 150) * 100}%`, background: first && won > 0 ? C.brass : C.jade }} />
              {first && <div style={{ position: 'absolute', left: `${(ms / 150) * 100 + 2}%`, top: -6, padding: '8px 20px', borderRadius: 9, background: C.brass, color: C.ink, fontSize: 24, fontWeight: 600, opacity: won, transform: `translateX(${(1 - won) * -18}px)` }}>Fastest here</div>}
            </div>
            <div style={{ textAlign: 'right', fontSize: 38, fontWeight: 580, fontVariantNumeric: 'tabular-nums', color: first && won ? C.brass : C.text }}>{now} <span style={{ fontSize: 26, color: C.soft, fontWeight: 400 }}>ms</span></div>
          </div>
        )
      })}
    </AbsoluteFill>
  )
}

function Switch({ off }: { off: number }) {
  return <div style={{ width: 84, height: 48, borderRadius: 24, background: `color-mix(in oklch, ${C.brass}, ${C.jade} ${off * 100}%)`, position: 'relative', transform: `scale(${1 - Math.sin(Math.min(1, off) * Math.PI) * 0.06})` }}><div style={{ position: 'absolute', top: 5, left: mix(41, 5, off), width: 38, height: 38, borderRadius: 19, background: off > 0.5 ? C.text : C.ink }} /></div>
}

function Devices() {
  const f = useCurrentFrame()
  const row = (i: number, name: string, meta: string, act: number, before: string, after: string, tag?: string) => {
    const t = ramp(f, 26 + i * 9, 44), on = ramp(f, act, 14)
    return (
      <div style={{ height: 176, padding: '0 44px', display: 'flex', alignItems: 'center', gap: 28, borderTop: i ? `1.5px solid ${C.line}` : undefined, opacity: t, transform: `translateY(${(1 - t) * 30}px)` }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 40, fontWeight: 540, display: 'flex', alignItems: 'center', gap: 18, whiteSpace: 'nowrap' }}>{name}{tag && <span style={{ fontSize: 23, background: C.brass, color: C.ink, borderRadius: 7, padding: '4px 14px', fontWeight: 600 }}>{tag}</span>}</div>
          <div style={{ fontSize: 26, color: C.soft, marginTop: 6 }}>{meta}</div>
        </div>
        <div style={{ position: 'relative', width: 290, height: 40, fontSize: 30, textAlign: 'right' }}>
          <span style={{ position: 'absolute', right: 0, color: C.soft, opacity: 1 - on, transform: `translateY(${on * -12}px)` }}>{before}</span>
          <span style={{ position: 'absolute', right: 0, color: C.warn, opacity: on, transform: `translateY(${(1 - on) * 12}px)`, whiteSpace: 'nowrap' }}>{after}</span>
        </div>
        {i === 2 ? null : <Switch off={on} />}
      </div>
    )
  }
  const left = Math.max(0, 3600 - Math.floor(Math.max(0, f - 150) / 60))
  return (
    <AbsoluteFill>
      <Window src="devices.png" x={760} y={110} w={1500} style={{ opacity: 0.22 * ramp(f, 0, 40), transform: `translateX(${-f * 0.12}px)` }} />
      <Head at={12} style={{ position: 'absolute', left: 150, top: 356, width: 610 }} sub="One tap, for one device or for everyone but you.">Block it, pause it, slow it down</Head>
      <div style={{ position: 'absolute', left: 820, top: 276, width: 950, background: C.card, borderRadius: 16, boxShadow: `0 0 0 1.5px ${C.line}, 0 50px 110px oklch(0.08 0.02 168 / 0.65)`, opacity: ramp(f, 16, 30) }}>
        {row(0, 'Unknown phone', '192.168.1.5', 96, 'Allowed', 'Blocked', 'New')}
        {row(1, 'Kids’ iPad', '192.168.1.6', 150, 'Allowed', `Paused, ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`)}
        {row(2, 'PlayStation 5', '192.168.1.7', 204, 'No limit', 'Limited to 5 Mbps')}
      </div>
    </AbsoluteFill>
  )
}

const FIXES = [['Switch DNS to Router default', 'Pages start 56 ms sooner'], ['Move Wi-Fi to channel 11', 'Leaves 14 neighbours behind'], ['Turn off WPS', 'Closes a way in']] as const

function Assistant() {
  const f = useCurrentFrame()
  const at = (i: number) => 88 + i * 46
  const score = 64 + FIXES.reduce((n, _, i) => n + ramp(f, at(i) + 8, 26) * 10.67, 0)
  return (
    <AbsoluteFill>
      <div style={{ position: 'absolute', left: 150, top: 226, width: 640 }}>
        <Rise at={10}><div style={{ fontSize: 250, fontWeight: 600, lineHeight: 1, letterSpacing: '-0.04em', color: C.brass, fontVariantNumeric: 'tabular-nums' }}>{Math.round(score)}</div></Rise>
        <Rise at={14}><div style={{ display: 'flex', gap: 5, alignItems: 'flex-end', height: 56, margin: '22px 0 44px' }}>{Array.from({ length: 25 }, (_, i) => <div key={i} style={{ width: 17, height: 32 + Math.floor(Math.min(i, 24 - i) / 3) * 6, background: i * 4 < score ? C.brass : C.raise }} />)}</div></Rise>
        <Head at={20} size={64} sub="If a change didn’t help, it undoes it.">It checks, fixes and measures again</Head>
      </div>
      <div style={{ position: 'absolute', left: 900, top: 246, width: 870 }}>
        {FIXES.map(([title, body], i) => {
          const t = ramp(f, 26 + i * 9, 44), press = ramp(f, at(i) - 8, 8) - ramp(f, at(i), 10), done = ramp(f, at(i) + 4, 18)
          return (
            <div key={title} style={{ height: 186, display: 'flex', alignItems: 'center', gap: 30, borderTop: `1.5px solid ${C.line}`, borderBottom: i === 2 ? `1.5px solid ${C.line}` : undefined, opacity: t, transform: `translateY(${(1 - t) * 30}px)` }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 38, fontWeight: 540 }}>{title}</div>
                <div style={{ fontSize: 28, color: done ? C.good : C.soft, marginTop: 8, opacity: mix(0.85, 1, done) }}>{body}</div>
              </div>
              <div style={{ width: 160, height: 68, position: 'relative' }}>
                <div style={{ position: 'absolute', inset: 0, borderRadius: 11, background: C.brass, color: C.ink, display: 'grid', placeItems: 'center', fontSize: 30, fontWeight: 580, opacity: 1 - done, transform: `scale(${1 - press * 0.06})` }}>Fix it</div>
                <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', opacity: done, transform: `scale(${mix(0.9, 1, done)})` }}><Check size={54} /></div>
              </div>
            </div>
          )
        })}
      </div>
    </AbsoluteFill>
  )
}

function Claude() {
  const f = useCurrentFrame()
  const type = (text: string, at: number, perFrame = 0.9) => text.slice(0, Math.max(0, Math.floor((f - at) * perFrame)))
  const words = 'It isn’t your line. Channel 6 is shared with 14 networks, and it gets crowded every evening. Move to channel 11?'.split(' ')
  const bubble = { borderRadius: 16, padding: '24px 32px', fontSize: 31, lineHeight: 1.45 }
  return (
    <AbsoluteFill>
      <Head at={12} style={{ position: 'absolute', left: 150, top: 340, width: 610 }} sub="MCP server and CLI included. You decide if it may only look, or change things too.">Let Claude find what’s wrong</Head>
      <div style={{ position: 'absolute', left: 860, top: 146, width: 910, height: 790, background: C.card, borderRadius: 18, boxShadow: `0 0 0 1.5px ${C.line}, 0 50px 110px oklch(0.08 0.02 168 / 0.65)`, padding: 44, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 26, opacity: ramp(f, 18, 34), transform: `translateY(${(1 - ramp(f, 18, 44)) * 36}px)` }}>
        <div style={{ ...bubble, alignSelf: 'flex-end', background: C.raise, minHeight: 45, minWidth: 60 }}>{type('The Wi-Fi crawls every evening. Why?', 44)}<span style={{ opacity: f < 90 && f % 24 < 14 ? 1 : 0, color: C.brass }}>|</span></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18, fontSize: 27, fontFamily: 'ui-monospace, Menlo, monospace', color: C.soft }}>
          {['network_status', 'get_history', 'run_checkup'].map((x, i) => {
            const t = ramp(f, 104 + i * 24, 26), ok = ramp(f, 122 + i * 24, 16)
            return <div key={x} style={{ display: 'flex', alignItems: 'center', gap: 18, opacity: t, transform: `translateX(${(1 - t) * -18}px)` }}><span style={{ width: 30, height: 30, opacity: mix(0.25, 1, ok) }}><Check /></span>bawaba.{x}</div>
          })}
        </div>
        <div style={{ fontSize: 33, lineHeight: 1.5, minHeight: 148 }}>{words.map((w, i) => <span key={i} style={{ opacity: ramp(f, 190 + i * 2.6, 12) }}>{w} </span>)}</div>
        <Rise at={268} y={18} style={{ alignSelf: 'flex-end' }}><div style={{ ...bubble, background: C.raise }}>Yes, go</div></Rise>
        <Rise at={296} y={18}><div style={{ display: 'flex', alignItems: 'center', gap: 18, fontSize: 33 }}><Check size={38} />Done. Measured again: clearer.</div></Rise>
      </div>
    </AbsoluteFill>
  )
}

function Phone({ src, x, at, tilt = 0, children }: { src: string; x: number; at: number; tilt?: number; children?: ReactNode }) {
  const f = useCurrentFrame()
  const t = ramp(f, at, 56), w = 372
  return (
    <div style={{ position: 'absolute', left: x, top: 138, width: w, height: (w * 844) / 390, borderRadius: 50, overflow: 'hidden', background: C.door, boxShadow: `0 0 0 9px oklch(0.13 0.015 168), 0 0 0 11px oklch(0.81 0.1 84 / 0.45), 0 60px 110px oklch(0.08 0.02 168 / 0.7)`, opacity: t, transform: `translateY(${(1 - t) * 90 - f * 0.05}px) rotate(${tilt * (1 - t * 0.4)}deg)` }}>
      <Img src={staticFile(src)} style={{ width: '100%', display: 'block' }} />
      {children}
    </div>
  )
}

/** The alert lands on the phone. */
function OnYourPhone() {
  const f = useCurrentFrame()
  const note = ramp(f, 104, 34)
  return (
    <AbsoluteFill>
      <Head at={12} style={{ position: 'absolute', left: 150, top: 330, width: 590 }} sub="An Android app of its own. New device at the door? It tells you.">The whole router, in your hand</Head>
      <Phone src="phone-device.png" x={1440} at={34} tilt={5} />
      <Phone src="phone-devices.png" x={820} at={26} tilt={-5} />
      <Phone src="phone-home.png" x={1130} at={16}>
        <div style={{ position: 'absolute', insetInline: 14, top: 16, padding: '20px 22px', borderRadius: 24, background: 'oklch(0.96 0.01 150)', color: C.dayText, boxShadow: '0 18px 40px oklch(0.08 0.02 168 / 0.55)', transform: `translateY(${(1 - note) * -230}px)` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span style={{ width: 46, height: 46, borderRadius: 12, background: C.green, display: 'grid', placeItems: 'center' }}><Mark size={28} /></span>
            <div><div style={{ fontSize: 21, fontWeight: 600 }}>Bawaba</div><div style={{ fontSize: 19 }}>Galaxy-A55 wants to join. Let it in?</div></div>
          </div>
        </div>
      </Phone>
    </AbsoluteFill>
  )
}

function Arabic() {
  const f = useCurrentFrame()
  return (
    <AbsoluteFill style={{ color: C.dayText }}>
      <Wall day />
      <div style={{ position: 'absolute', insetInline: 0, top: 70, textAlign: 'center' }}><Head at={22} size={66}><span dir="rtl" style={{ letterSpacing: 0 }}>وبالعربي كمان</span><span style={{ color: C.dayBrass, margin: '0 28px' }}>/</span>In Arabic too</Head></div>
      <Window src="home-ar.png" x={210} y={196} w={1500} style={{ transform: `translateY(${(1 - ramp(f, 6, 60)) * 60}px) scale(${1 + f * 0.00016})`, transformOrigin: '50% 30%', boxShadow: '0 0 0 1.5px oklch(0.55 0.098 74 / 0.4), 0 50px 110px oklch(0.29 0.045 166 / 0.28)' }} />
    </AbsoluteFill>
  )
}

type Lang = 'en' | 'ar'
const SOCIAL_LINE: Record<Lang, string> = { en: 'Control your home router from your phone', ar: 'اتحكم في راوتر البيت من موبايلك' }

export function End({ still, lang = 'en' }: { still?: boolean; lang?: Lang }) {
  const now = useCurrentFrame()
  const f = still ? 200 : now
  return (
    <AbsoluteFill>
      <Gate x={-40} base={1084} w={2000} h={330} rise={(i) => ramp(f, 8 + Math.abs(i - 23.5) * 1.2, 60)} lit={ramp(f, 60, 60, MOVE)} />
      <div style={{ position: 'absolute', insetInline: 0, top: 150, display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
        <Mark size={150} draw={ramp(f, 14, 60, MOVE)} />
        <Rise at={still ? -60 : 40}><div style={{ fontSize: 128, fontWeight: 600, letterSpacing: '-0.025em', marginTop: 18, lineHeight: 1.2 }}>Bawaba <span dir="rtl" style={{ color: C.brass, letterSpacing: 0 }}>بوابة</span></div></Rise>
        <Rise at={still ? -60 : 52}><div dir={still && lang === 'ar' ? 'rtl' : 'ltr'} style={{ fontSize: 38, color: C.soft, marginTop: 6 }}>{still ? SOCIAL_LINE[lang] : 'Free and open source. For Android and your Mac.'}</div></Rise>
        <Rise at={still ? -60 : 64}><div style={{ fontSize: 36, marginTop: 34, fontWeight: 520 }}>bawaba.mohamedgado.com</div></Rise>
      </div>
    </AbsoluteFill>
  )
}

const CUTS = { dns: 540, devices: 870, assistant: 1170, claude: 1470, phone: 1850, arabic: 2150, end: 2360 }
export const LENGTH = 2580

/** Leaves by dimming and lifting, so the next scene enters a room that is already clear. */
function Scene({ length, hard, children }: { length: number; hard?: boolean; children: ReactNode }) {
  const f = useCurrentFrame()
  const o = hard ? 0 : ramp(f, length - 16, 16, (x) => x * x)
  return <AbsoluteFill style={{ opacity: 1 - o, transform: `translateY(${o * -24}px)` }}>{children}</AbsoluteFill>
}

export function Film() {
  return (
    <AbsoluteFill style={{ fontFamily: FONT, color: C.text, fontWeight: 400 }}>
      <Wall />
      <Sequence durationInFrames={CUTS.dns}><Scene length={CUTS.dns} hard><Opening /></Scene></Sequence>
      <Sequence from={CUTS.dns} durationInFrames={330}><Scene length={330}><Dns /></Scene></Sequence>
      <Sequence from={CUTS.devices} durationInFrames={300}><Scene length={300}><Devices /></Scene></Sequence>
      <Sequence from={CUTS.assistant} durationInFrames={300}><Scene length={300}><Assistant /></Scene></Sequence>
      <Sequence from={CUTS.claude} durationInFrames={380}><Scene length={380}><Claude /></Scene></Sequence>
      <Sequence from={CUTS.phone} durationInFrames={300}><Scene length={300} hard><OnYourPhone /></Scene></Sequence>
      <Sequence from={CUTS.arabic} durationInFrames={210}><Arabic /></Sequence>
      <Sequence from={CUTS.end}><End /></Sequence>
      <Shutters at={CUTS.dns} />
      <Shutters at={CUTS.arabic} />
      <Shutters at={CUTS.end} />
    </AbsoluteFill>
  )
}

/** The social preview, 1280 x 640, one per page language. */
export function Social({ lang }: { lang?: Lang }) {
  return (
    <AbsoluteFill style={{ fontFamily: FONT, color: C.text }}>
      <div style={{ position: 'absolute', width: 1920, height: 1080, transform: 'scale(0.6667) translateY(-60px)', transformOrigin: '0 0' }}><Wall /><End still lang={lang} /></div>
    </AbsoluteFill>
  )
}
