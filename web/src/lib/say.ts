import { dict, type Key } from './dict.ts'

export type Lang = 'en' | 'ar'
export type Params = Record<string, string | number | boolean | null | undefined>
/** Latin digits in both languages: IPs, channels and speeds are read against the router's own labels. */
export const LOCALE: Record<Lang, string> = { en: 'en-GB', ar: 'ar-EG-u-nu-latn' }
const rules = { en: new Intl.PluralRules('en'), ar: new Intl.PluralRules('ar') }
export const isKey = (k: string): k is Key => Object.hasOwn(dict, k)

/** `{x}` is a value. `{n|one:# day|other:# days}` picks wording by count, and `0:` wins for zero. */
export function say(lang: Lang, key: string, params: Params = {}): string {
  const s: string = isKey(key) ? dict[key][lang === 'ar' ? 1 : 0] : key
  return s.replace(/\{(\w+)(?:\|([^{}]*))?\}/g, (_, k: string, forms?: string) => {
    const v = params[k]
    if (v === null || v === undefined) return '–'
    const shown = typeof v === 'number' ? new Intl.NumberFormat(LOCALE[lang], { maximumFractionDigits: 1 }).format(v) : String(v)
    if (!forms) return shown
    const by = Object.fromEntries(forms.split('|').map((f) => [f.slice(0, f.indexOf(':')), f.slice(f.indexOf(':') + 1)]))
    return ((Number(v) === 0 ? by['0'] : undefined) ?? by[rules[lang].select(Number(v))] ?? by.other ?? '#').replace('#', shown)
  })
}
