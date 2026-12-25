import { useState } from 'react'
import { cn } from 'cn'
import { Confirm, Failure, Loading, Page, useAct } from '@/components/bits'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { macLabel, post, refresh, useGet, type LogEvent } from '@/lib/api'
import type { Key } from '@/lib/dict'
import { useI18n } from '@/lib/i18n'

const LINE = ['internet_down', 'internet_up', 'router_error', 'router_back', 'reconnect', 'reboot', 'connected', 'watching', 'login_failed']
const DEVICES = ['device_joined', 'blocked', 'unblocked', 'paused', 'pause_ended', 'schedule_on', 'schedule_off', 'everyone_cut', 'everyone_restored', 'renamed']
const FILTERS = {
  all: () => true,
  devices: (e: LogEvent) => DEVICES.includes(e.kind),
  changes: (e: LogEvent) => !DEVICES.includes(e.kind) && !LINE.includes(e.kind),
  line: (e: LogEvent) => LINE.includes(e.kind),
}

const WAY = new Map<unknown, string>([['1', '.on'], [true, '.on'], ['0', '.off'], [false, '.off']])
/** A switch's line says which way it went. Lines written before the log kept a name still read well. */
function wording(e: LogEvent, named: boolean, has: (key: string) => boolean) {
  return [`e.${e.kind}${WAY.get(e.data.value ?? e.data.enabled) ?? '.none'}`, ...(named ? [] : [`e.${e.kind}.any`])].find(has) ?? `e.${e.kind}`
}

export function Log() {
  const { t, has, date } = useI18n()
  const [filter, setFilter] = useState<keyof typeof FILTERS>('all')
  const events = useGet<LogEvent[]>('/events?limit=500', { every: 15_000 })
  const clear = useAct(async () => { await post('/events/clear'); await refresh('/events') })
  const shown = events.data?.filter(FILTERS[filter]) ?? []
  const days = Map.groupBy(shown, (e) => new Date(e.at).toDateString())

  return (
    <Page
      title={t('nav.log')}
      actions={
        <>
          <ToggleGroup type="single" variant="outline" className="flex-wrap" value={filter} onValueChange={(v) => v && setFilter(v as typeof filter)}>
            {(Object.keys(FILTERS) as (typeof filter)[]).map((f) => <ToggleGroupItem key={f} value={f}>{t(`log.filter.${f}`)}</ToggleGroupItem>)}
          </ToggleGroup>
          {!!events.data?.length && <Confirm destructive title={t('log.clear.title')} body={t('log.clear.body')} action={t('log.clear')} onConfirm={() => clear.mutate()}><Button variant="ghost">{t('log.clear')}</Button></Confirm>}
        </>
      }
    >
      {events.error ? <Failure error={events.error} retry={() => void events.refetch()} /> : !events.data ? <Loading rows={8} /> : !shown.length ? <p className="border-y py-10 text-center text-muted-foreground">{t('log.empty')}</p> : (
        <div className="flex flex-col gap-8">
          {[...days].map(([day, list]) => (
            <section key={day}>
              <h2 className="mb-1">{date(list[0]!.at, { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
              <ol className="divide-y border-y">
                {list.map((e) => {
                  const mac = e.data.mac && macLabel(String(e.data.mac))
                  const key = wording(e, !!(e.data.name || mac), has)
                  const setting = e.kind === 'setToggle' && (has(`rt.t.${e.data.id}`) ? t(`rt.t.${e.data.id}` as Key) : e.data.id)
                  const data = { ...e.data, name: e.data.name || setting || mac || t('dev.unnamed'), was: e.data.was || mac, ...(has(`ai.${e.data.tool}`) ? { tool: t(`ai.${e.data.tool}` as Key) } : {}) }
                  return (
                    <li key={e.id} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 py-2.5">
                      <time dateTime={new Date(e.at).toISOString()} className="text-muted-foreground">{date(e.at, { hour: 'numeric', minute: '2-digit' })}</time>
                      <span className={cn('break-words', e.kind === 'internet_down' && 'text-bad')}>
                        {has(key) ? t(key as Key, data) : e.kind}
                        {(e.data.by === 'assistant' || e.data.by === 'ai') && <span className="text-muted-foreground"> {t(`as.by.${e.data.by}`)}</span>}
                      </span>
                    </li>
                  )
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </Page>
  )
}
