import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { cn } from 'cn'
import type { Health } from '@/lib/api'
import { BAR_MS, BARS, crest, fillPct, toBars, typicalMs } from '@/lib/gate'
import { Legend } from './bits.tsx'
import { useI18n } from '@/lib/i18n'

/** Pattern as well as colour, so the three states survive colour blindness and a dim screen. */
const BAR = { none: '', good: 'bg-brass', slow: 'bg-dots text-warn', outage: 'bg-hatch text-bad' }

/** The signature: an iron gate whose bars are the line's last 24 hours. */
export function Gate({ health, className }: { health: Health; className?: string }) {
  const { t, date, ms, duration, dir } = useI18n()
  const [at, setAt] = useState<number | null>(null)
  const bars = useMemo(() => toBars(health, Date.now()), [health])
  const typical = typicalMs(health)
  const time = (x: number) => date(x, { hour: 'numeric', minute: '2-digit' })
  const summary = typical === null ? t('home.starting') : t('home.gate.summary', { outages: health.outages.length, ms: Math.round(typical) })
  const reading = (i: number) => {
    const b = bars[i]!
    return { when: `${time(b.from)} – ${time(b.from + BAR_MS)}`, what: b.state === 'none' ? t('home.gate.nodata') : b.outageMin >= 2 ? `${t('home.gate.outage')}, ${duration(b.outageMin * 60)}` : b.state === 'outage' ? t('home.gate.outage') : ms(b.ms) }
  }
  const now = at === null ? null : reading(at)
  const point = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    setAt(Math.max(0, Math.min(BARS - 1, Math.floor((dir === 'rtl' ? 1 - x : x) * BARS))))
  }
  const step = (e: KeyboardEvent) => {
    const by = { ArrowLeft: dir === 'rtl' ? 1 : -1, ArrowRight: dir === 'rtl' ? -1 : 1, Home: -BARS, End: BARS }[e.key]
    if (!by) return
    e.preventDefault()
    setAt((i) => Math.max(0, Math.min(BARS - 1, (i ?? BARS) + by)))
  }

  return (
    <figure className={cn('flex flex-col', className)}>
      <div
        role="slider" tabIndex={0} aria-label={t('home.gate')} aria-valuemin={1} aria-valuemax={BARS} aria-valuenow={(at ?? BARS - 1) + 1} aria-valuetext={now ? `${now.when}: ${now.what}` : summary}
        className="flex h-44 touch-pan-y items-end gap-px sm:h-60 sm:gap-[3px]"
        onPointerDown={point} onPointerMove={point} onPointerLeave={(e) => e.pointerType === 'mouse' && setAt(null)}
        onKeyDown={step} onBlur={() => setAt(null)}
      >
        {bars.map((x, i) => (
          <div key={x.from} className="flex h-full min-w-0 flex-1 items-end">
            <div
              className={cn('relative w-full border-t-2 transition-colors duration-150', at === i ? 'border-foreground bg-foreground/14' : x.state === 'none' ? 'border-input bg-foreground/4' : 'border-brass/60 bg-foreground/7')}
              style={{ height: `${crest(i)}%` }}
            >
              {x.state !== 'none' && (
                <div
                  className={cn('gate-bar absolute inset-x-0 bottom-0', BAR[x.state])}
                  style={{ height: x.state === 'outage' ? '100%' : `${fillPct(i, x.fill)}%`, animationDelay: `${Math.min(i, BARS - 1 - i) * 5}ms` }}
                />
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="inlay" />
      <div className="flex justify-between pt-1.5 text-xs text-muted-foreground" aria-hidden>
        {[0, 12, 24, 36].map((i) => <span key={i}>{time(bars[i]!.from)}</span>)}
        <span>{time(bars[BARS - 1]!.from + BAR_MS)}</span>
      </div>
      <figcaption className="mt-3 flex flex-col gap-2 text-sm">
        <span className="flex min-h-6 flex-wrap justify-between gap-x-6 gap-y-1">
          <span>{summary}</span>
          <span className="text-muted-foreground">{now ? <>{now.when}: <strong className="text-foreground">{now.what}</strong></> : t('home.gate.legend')}</span>
        </span>
        <Legend items={[[BAR.good, t('home.gate.good')], [BAR.slow, t('home.gate.slow')], [BAR.outage, t('home.gate.outage')]]} />
      </figcaption>
    </figure>
  )
}
