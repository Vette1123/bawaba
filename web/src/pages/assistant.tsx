import { LoaderCircle } from 'lucide-react'
import { Failure, Loading, Page, Section, useAct } from '@/components/bits'
import { FindingRow, useFindingText } from '@/components/finding'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldLabel } from '@/components/ui/field'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { post, refresh, useGet, useLive, type AssistantState, type Autopilot } from '@/lib/api'
import type { Key } from '@/lib/dict'
import { useI18n } from '@/lib/i18n'

const STEPS = ['line', 'wifi', 'settings', 'dns', 'internet']

type Hours = Pick<Autopilot, 'quietStart' | 'quietEnd'>
export function QuietHours({ value, onChange, disabled }: { value: Hours; onChange: (v: Partial<Hours>) => void; disabled?: boolean }) {
  const { t, clock } = useI18n()
  return (
    <span className="flex items-center gap-2">
      {([['quietStart', 'quietEnd', 'dev.schedule.from'], ['quietEnd', 'quietStart', 'dev.schedule.to']] as const).map(([k, other, label]) => (
        <Select key={k} value={String(value[k])} onValueChange={(v) => onChange({ [k]: Number(v) })} disabled={disabled}>
          <SelectTrigger aria-label={t(label)}><SelectValue /></SelectTrigger>
          <SelectContent>{Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)} disabled={h === value[other]}>{clock(h * 60)}</SelectItem>)}</SelectContent>
        </Select>
      ))}
    </span>
  )
}

export function useCheckup() {
  const { t, has } = useI18n()
  const live = useLive('checkup')
  const run = useAct(async () => { await post('/assistant/check'); await refresh('/assistant') })
  const step = live?.step ?? null
  const running = run.isPending || !!step
  return {
    running,
    button: <Button disabled={running} onClick={() => run.mutate()}>{running && <LoaderCircle className="animate-spin" />}{t('as.run')}</Button>,
    progress: (
      <div role="status" className="flex flex-col gap-2 py-2">
        <p>{step && has(`as.step.${step}`) ? t(`as.step.${step}` as Key) : t('as.step.line')}…</p>
        <Progress value={((Math.max(0, STEPS.indexOf(step ?? 'line')) + 0.5) / STEPS.length) * 100} />
      </div>
    ),
  }
}

export function Assistant({ state, snapshot }: ViewProps) {
  const { t, ago, clock } = useI18n()
  const text = useFindingText()
  const { data, error, isPending, refetch } = useGet<AssistantState>('/assistant')
  const checkup = useCheckup()
  const undo = useAct(async (id: number) => { await post('/assistant/undo', { id }); await refresh('/assistant', 'call:') }, t('as.result.undone'))
  const auto = data?.autopilot ?? state.settings.autopilot
  const save = useAct(async (p: Partial<Autopilot>) => { await post('/settings', { autopilot: p }); await refresh('/assistant', '/state') })
  const report = data?.report
  const todo = report?.findings.filter((f) => f.level !== 'good') ?? []
  const good = report?.findings.filter((f) => f.level === 'good') ?? []
  const can = !snapshot || snapshot.capabilities.some((c) => ['setLan', 'setWifi', 'setToggle', 'reboot'].includes(c))

  return (
    <Page
      title={report ? t('as.score', { n: report.score }) : t('nav.assistant')}
      intro={report ? t('as.checked', { time: ago(report.at) }) : data && t('home.assistant.never')}
      actions={checkup.button}
    >
      {checkup.running && checkup.progress}
      {isPending && <Loading rows={5} />}
      <div className="grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-10">
          {error && !data && <Failure error={error} retry={() => void refetch()} />}
          {report && (
            <Section title={t('as.todo')}>
              {todo.length ? <ul className="divide-y border-y">{todo.map((f) => <FindingRow key={f.key} finding={f} />)}</ul> : <p className="border-y py-4">{t('home.assistant.clear')}</p>}
            </Section>
          )}
          {good.length > 0 && <Section title={t('as.good')}><ul className="divide-y border-y">{good.map((f) => <FindingRow key={f.key} finding={f} />)}</ul></Section>}
          {data && <Section title={t('as.history')}>
            {data.history.length ? (
              <ul className="divide-y border-y">
                {data.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="font-medium break-words">{text(h.finding, h.data).title}</p>
                      <p className="text-sm text-muted-foreground">{t(`as.result.${h.result}` as Key)} {t(h.by === 'assistant' ? 'as.by.assistant' : h.by === 'ai' ? 'as.by.ai' : 'as.by.user')}, {ago(h.at)}</p>
                    </div>
                    {h.canUndo && <Button variant="outline" size="sm" disabled={undo.isPending} onClick={() => undo.mutate(h.id)}>{t('undo')}</Button>}
                  </li>
                ))}
              </ul>
            ) : <p className="border-y py-4 text-muted-foreground">{t('as.history.empty')}</p>}
          </Section>}
        </div>

        {can && <Section
          title={t('as.auto')} hint={t('as.auto.hint')} className="self-start lg:sticky lg:top-10"
          actions={<><span className="text-sm text-muted-foreground">{t(auto.on ? 'on' : 'off')}</span><Switch aria-label={t('as.auto')} checked={auto.on} onCheckedChange={(on) => save.mutate({ on })} /></>}
        >
          <div className="divide-y border-y">
            {(['dns', 'wifi', 'security', 'restart'] as const).map((k) => (
              <Field key={k} orientation="horizontal" className="py-3" data-disabled={!auto.on || undefined}>
                <FieldContent><FieldLabel htmlFor={`auto-${k}`}>{t(`as.auto.${k}`)}</FieldLabel></FieldContent>
                <Switch id={`auto-${k}`} disabled={!auto.on} checked={auto[k]} onCheckedChange={(v) => save.mutate({ [k]: v })} />
              </Field>
            ))}
            <fieldset className="flex flex-wrap items-center justify-between gap-3 py-3" disabled={!auto.on}>
              <legend className="contents"><span className="max-w-[24ch] text-sm font-medium">{t('as.auto.quiet')}</span></legend>
              <QuietHours value={auto} disabled={!auto.on} onChange={(v) => save.mutate(v)} />
            </fieldset>
          </div>
        </Section>}
      </div>
    </Page>
  )
}
