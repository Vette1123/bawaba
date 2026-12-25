import { APP, post } from './api.ts'
import { Direction } from 'radix-ui'
import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Key } from './dict.ts'
import { isKey as has, LOCALE, say, type Lang, type Params } from './say.ts'

function make(lang: Lang) {
  const i = lang === 'ar' ? 1 : 0
  const locale = LOCALE[lang]
  const num = (n: number, digits = 0) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n)
  const t = (key: Key, params?: Params) => say(lang, key, params)
  const unit = (n: number, u: string, digits = 0) =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: digits }).format(n)
  const duration = (sec: number) => {
    const m = Math.round(sec / 60)
    if (m < 60) return unit(Math.max(1, m), 'minute')
    if (m < 600 && m % 60) return `${unit(Math.floor(m / 60), 'hour')} ${unit(m % 60, 'minute')}`
    if (m < 1440) return unit(Math.round(m / 60), 'hour')
    return unit(Math.floor(m / 1440), 'day')
  }
  const rel = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const ago = (at: number) => {
    const s = (at - Date.now()) / 1000
    const a = Math.abs(s)
    if (a < 45) return rel.format(0, 'second')
    if (a < 3600) return rel.format(Math.round(s / 60), 'minute')
    if (a < 86_400) return rel.format(Math.round(s / 3600), 'hour')
    return rel.format(Math.round(s / 86_400), 'day')
  }
  const bytes = (b: number) => {
    if (b < 1) return num(0)
    const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const
    const k = Math.min(4, Math.floor(Math.log10(b) / 3))
    const n = b / 1000 ** k
    return unit(n, units[k]!, n < 10 && k > 1 ? 1 : 0)
  }
  /** Bits per second as Mbps, the unit WE sells. */
  const mbpsUnit = i ? 'ميجابت/ث' : 'Mbps'
  const mbps = (bps: number) => `${num(bps / 1e6, bps < 10e6 ? 1 : 0)} ${mbpsUnit}`
  const ms = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${num(n)} ${i ? 'م.ث' : 'ms'}`)
  /** Hours read the same everywhere, 5:30 pm, as Arabic does by itself. */
  const date = (at: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, o.hour ? { hour12: true, ...o } : o).format(at)
  const clock = (min: number) => date(new Date(2026, 0, 1, Math.floor(min / 60), min % 60).getTime(), { hour: 'numeric', minute: '2-digit' })
  /** Names in a row. Each keeps its own direction, so an English name does not scramble an Arabic sentence. */
  const list = (xs: string[]) => xs.map((x) => `\u2068${x}\u2069`).join(i ? '، ' : ', ')
  return { lang, dir: (i ? 'rtl' : 'ltr') as 'rtl' | 'ltr', t, has, num, unit, duration, ago, bytes, mbps, mbpsUnit, ms, date, clock, list }
}
export type I18n = ReturnType<typeof make>

const Ctx = createContext<I18n & { setLang: (l: Lang) => void }>(null!)
export const useI18n = () => use(Ctx)

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, set] = useState<Lang>(() => {
    const saved = new URLSearchParams(location.search).get('lang') ?? localStorage.getItem('lang')
    return saved === 'ar' || saved === 'en' ? saved : navigator.language.startsWith('ar') ? 'ar' : 'en'
  })
  // The server writes its alerts in the language last chosen here.
  const value = useMemo(() => ({ ...make(lang), setLang: (l: Lang) => { set(l); post('/settings', { lang: l }).catch(() => {}) } }), [lang])
  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = value.dir
    localStorage.setItem('lang', lang)
    // On the phone the alerts follow the screens from the start, not only after a choice.
    if (APP) post('/settings', { lang }).catch(() => {})
  }, [lang, value.dir])
  return (
    <Ctx value={value}>
      <Direction.Provider dir={value.dir}>{children}</Direction.Provider>
    </Ctx>
  )
}
