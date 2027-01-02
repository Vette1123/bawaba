import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useI18n } from '@/lib/i18n'

export interface Hours { from: string; to: string; days: string }
export const toMin = (v: string) => { const [h, m] = v.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0) }
export const toTime = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`

export function useDay() {
  const { date } = useI18n()
  // 1 Feb 2026 is a Sunday. Short Arabic names read better without their article.
  return (d: number, weekday: 'short' | 'long' = 'short') => date(new Date(2026, 1, 1 + d).getTime(), { weekday }).replace(/^ال/, weekday === 'short' ? '' : '$&')
}

/** Days of the week, starting on Saturday as in Egypt, and the hours between two times. */
export function HoursFields({ id, value: v, onChange, children }: { id: string; value: Hours; onChange: (h: Hours) => void; children?: React.ReactNode }) {
  const { t } = useI18n()
  const day = useDay()
  return (
    <>
      <ToggleGroup type="multiple" variant="outline" size="sm" className="w-full flex-wrap gap-1 *:flex-auto *:px-0.5" value={[...v.days]} onValueChange={(d) => d.length && onChange({ ...v, days: d.sort().join('') })}>
        {[6, 0, 1, 2, 3, 4, 5].map((d) => <ToggleGroupItem key={d} value={String(d)} aria-label={day(d, 'long')}>{day(d)}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="flex flex-wrap items-end gap-3">
        <Field className="w-auto min-w-34 flex-1 sm:flex-none"><FieldLabel htmlFor={`${id}-from`}>{t('dev.schedule.from')}</FieldLabel><Input id={`${id}-from`} type="time" required value={v.from} onChange={(e) => onChange({ ...v, from: e.target.value })} /></Field>
        <Field className="w-auto min-w-34 flex-1 sm:flex-none"><FieldLabel htmlFor={`${id}-to`}>{t('dev.schedule.to')}</FieldLabel><Input id={`${id}-to`} type="time" required value={v.to} onChange={(e) => onChange({ ...v, to: e.target.value })} /></Field>
        {children}
      </div>
    </>
  )
}
