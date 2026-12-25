import { dict, type Key } from './dict.ts'

export type Lang = 'en' | 'ar'
export type Params = Record<string, string | number | boolean | null | undefined>
/** Latin digits in both languages: IPs, channels and speeds are read against the router's own labels. */
export const LOCALE: Record<Lang, string> = { en: 'en-GB', ar: 'ar-EG-u-nu-latn' }
const rules = { en: new Intl.PluralRules('en'), ar: new Intl.PluralRules('ar') }
let app = false
/** The Android app: a line that ends in `.app` replaces the one that speaks of a Mac. */
export const inApp = () => { app = true }
export const isKey = (k: string): k is Key => Object.hasOwn(dict, k)

/** `{x}` is a value. `{n|one:# day|other:# days}` picks wording by count, and `0:` wins for zero. */
export type Isp = 'we' | 'vodafone' | 'orange' | 'etisalat'
/** The company behind this line. Only WE's number is certain, so the others go by name. */
export const isp: { id: Isp | null } = { id: null }
const HELP: Record<Isp | 'unknown', [string, string]> = {
  we: ['111', '111'], vodafone: ['Vodafone', 'فودافون'], orange: ['Orange', 'أورنج'], etisalat: ['e&', 'e& (اتصالات)'], unknown: ['your internet company', 'شركة النت'],
}

export function say(lang: Lang, key: string, params: Params = {}): string {
  const own = `${key}.app`
  const k = app && isKey(own) ? own : key
  const s: string = isKey(k) ? dict[k][lang === 'ar' ? 1 : 0] : k
  return s.replace(/\{(\w+)(?:\|([^{}]*))?\}/g, (_, k: string, forms?: string) => {
    const v = k === 'help' ? HELP[isp.id ?? 'unknown'][lang === 'ar' ? 1 : 0] : params[k]
    if (v === null || v === undefined) return '–'
    const shown = typeof v === 'number' ? new Intl.NumberFormat(LOCALE[lang], { maximumFractionDigits: 1 }).format(v) : String(v)
    if (!forms) return shown
    const by = Object.fromEntries(forms.split('|').map((f) => [f.slice(0, f.indexOf(':')), f.slice(f.indexOf(':') + 1)]))
    return ((Number(v) === 0 ? by['0'] : undefined) ?? by[rules[lang].select(Number(v))] ?? by.other ?? '#').replace('#', shown)
  })
}
