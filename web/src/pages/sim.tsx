import { MapPin, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { cn } from 'cn'
import { Confirm, Facts, Failure, Loading, Page, Section, useAct } from '@/components/bits'
import type { ViewProps } from '@/components/shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { call, refresh, useCall, type LineStats, type MobileInfo, type Sms } from '@/lib/api'
import type { Key } from '@/lib/dict'
import { useI18n } from '@/lib/i18n'
import { signalGrade, signalScore } from '@/lib/signal'

interface Spot { name: string; score: number }

/** Walk the router around the house while this updates, and it remembers which place was best. */
function Finder({ id }: { id: string }) {
  const { t, num } = useI18n()
  const key = `spots:${id}`
  const [on, setOn] = useState(false)
  const [best, setBest] = useState(0)
  const [name, setName] = useState('')
  const [spots, setSpots] = useState<Spot[]>(() => { try { return JSON.parse(localStorage.getItem(key) ?? '[]') as Spot[] } catch { return [] } })
  const keep = (s: Spot[]) => { const sorted = [...s].sort((a, b) => b.score - a.score).slice(0, 12); setSpots(sorted); localStorage.setItem(key, JSON.stringify(sorted)) }
  const [since, setSince] = useState(0)
  const { data, dataUpdatedAt, isError } = useCall<LineStats>('line', on, 2_500)
  // Only a reading taken since Start counts: the last one may belong to another room.
  const now = on && !isError && dataUpdatedAt >= since ? signalScore(data) : null
  useEffect(() => { if (on && now !== null) setBest((b) => Math.max(b, now)) }, [on, now])
  // Asking the router every few seconds is only worth it while someone is looking.
  useEffect(() => { if (!on) return; const id = setTimeout(() => setOn(false), 10 * 60_000); return () => clearTimeout(id) }, [on])
  const save = (e: FormEvent) => { e.preventDefault(); if (now === null || !name.trim()) return; keep([...spots.filter((s) => s.name !== name.trim()), { name: name.trim(), score: now }]); setName('') }
  return (
    <Section title={t('sim.find')} hint={t('sim.find.hint')}>
      {on && (
        <div className="border-y py-5">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
            <p role="status" className="text-4xl font-semibold">{now === null ? '–' : num(now)}<span className="ms-2 text-base font-normal text-muted-foreground">{now === null ? t('sim.wait') : t(`sim.grade.${signalGrade(now)}` as Key)}</span></p>
            {best > 0 && <p className="text-sm text-muted-foreground">{t('sim.best', { n: best })}</p>}
          </div>
          <div className="relative mt-3 h-3 bg-secondary" aria-hidden>
            <span className="absolute inset-y-0 start-0 w-full origin-left bg-brass transition-transform duration-250 ease-out rtl:origin-right" style={{ transform: `scaleX(${(now ?? 0) / 100})` }} />
            {best > 0 && <span className="absolute -inset-y-1 w-0.5 bg-foreground" style={{ insetInlineStart: `${best}%` }} />}
          </div>
          <form onSubmit={save} className="mt-5 max-w-md">
            <Field>
              <FieldLabel htmlFor="spot">{t('sim.spot')}</FieldLabel>
              <InputGroup>
                <InputGroupInput id="spot" required dir="auto" autoComplete="off" maxLength={30} placeholder={t('sim.spot.example')} value={name} onChange={(e) => setName(e.target.value)} />
                <InputGroupAddon align="inline-end"><InputGroupButton type="submit" disabled={now === null}><MapPin aria-hidden />{t('sim.spot.keep')}</InputGroupButton></InputGroupAddon>
              </InputGroup>
            </Field>
          </form>
        </div>
      )}
      <Button size="lg" variant={on ? 'outline' : 'default'} className="self-start" onClick={() => { setOn(!on); setBest(0); setSince(Date.now()) }}>{t(on ? 'sim.stop' : 'sim.start')}</Button>
      {spots.length > 0 && (
        <ol className="divide-y border-y">
          {spots.map((s, i) => (
            <li key={s.name} className="flex items-center gap-3 py-2">
              <span dir="auto" className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.name}{i === 0 && spots.length > 1 && <Badge className="ms-2">{t('sim.spot.best')}</Badge>}</span>
              <strong className="font-semibold">{num(s.score)}</strong>
              <Button variant="ghost" size="icon-sm" aria-label={t('sim.spot.remove', { name: s.name })} onClick={() => keep(spots.filter((x) => x !== s))}><X /></Button>
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}

function Messages() {
  const { t, ago } = useI18n()
  const { data, error, refetch } = useCall<Sms[]>('messages')
  return (
    <Section title={t('sim.messages')} hint={t('sim.messages.hint')}>
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : !data.length ? <p className="text-muted-foreground">{t('sim.messages.none')}</p> : (
        <ul className="divide-y border-y">
          {data.slice(0, 50).map((m) => (
            <li key={m.id} className="py-3">
              <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className={cn('min-w-0 [overflow-wrap:anywhere]', m.unread ? 'font-semibold' : 'font-medium')}><bdi>{m.from}</bdi></span>
                <span className="text-sm text-muted-foreground">{ago(m.at)}</span>
              </p>
              <p className="mt-1 max-w-[68ch] text-muted-foreground [overflow-wrap:anywhere]"><bdi className="whitespace-pre-line">{m.text}</bdi></p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

export function Sim({ snapshot: s }: ViewProps) {
  const { t, has, bytes, num } = useI18n()
  const caps = s?.capabilities ?? []
  const line = s?.line
  const { data: sim, error, refetch } = useCall<MobileInfo>('mobile', caps.includes('mobile'))
  const [next, setNext] = useState<string | null>(null)
  const change = useAct(async (network: string) => { await call('setNetwork', { network }); await refresh('call:mobile') }, t('sim.network.done'))
  if (!s) return <Page title={t('nav.sim')}><Loading /></Page>
  if (line?.kind !== 'cellular' && !caps.includes('mobile')) return <Page title={t('nav.sim')}><p className="text-muted-foreground">{t('sim.none')}</p></Page>
  const score = signalScore(line)
  const netName = (n: string) => (has(`sim.net.${n}`) ? t(`sim.net.${n}` as Key) : n)
  return (
    <Page title={t('nav.sim')} intro={t('sim.intro')}>
      <div className="grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-10">
          <Section title={t('sim.signal')} hint={score === null ? undefined : t(`sim.advice.${signalGrade(score)}` as Key)}>
            <Facts className="border-y" rows={[
              [t('sim.quality'), score === null ? undefined : t(`sim.grade.${signalGrade(score)}` as Key)],
              [t('sim.operator'), line?.operator && <bdi>{line.operator}</bdi>],
              [t('sim.network'), line?.mode && <span className="ltr">{[line.mode, line.band].filter(Boolean).join(' · ')}</span>],
              [t('sim.rsrp'), line?.rsrpDbm === undefined ? undefined : <span className="ltr">{num(line.rsrpDbm)} dBm</span>],
              [t('sim.sinr'), line?.sinrDb === undefined ? undefined : <span className="ltr">{num(line.sinrDb)} dB</span>],
              [t('sim.rsrq'), line?.rsrqDb === undefined ? undefined : <span className="ltr">{num(line.rsrqDb)} dB</span>],
            ]} />
          </Section>
          {caps.includes('line') && <Finder id={s.router.id} />}
        </div>
        <div className="flex min-w-0 flex-col gap-10">
          <Section title={t('sim.card')}>
            {error ? <Failure error={error} retry={() => void refetch()} /> : !sim ? <Loading /> : (
              <>
                <Facts className="border-y" rows={[
                  [t('sim.state'), sim.sim && t(`sim.state.${sim.sim}`)],
                  [t('sim.roaming'), sim.roaming === undefined ? undefined : t(sim.roaming ? 'yes' : 'no')],
                  [t('sim.month'), sim.monthRxBytes === undefined ? undefined : bytes(sim.monthRxBytes + (sim.monthTxBytes ?? 0))],
                ]} />
                {caps.includes('setNetwork') && !!sim.networkOptions?.length && (
                  <Field className="max-w-xs">
                    <FieldLabel htmlFor="net">{t('sim.network.pick')}</FieldLabel>
                    <Select value={sim.network} disabled={change.isPending} onValueChange={(v) => setTimeout(() => setNext(v)) /* the Enter that picked it must not also press Cancel */}>
                      <SelectTrigger id="net"><SelectValue /></SelectTrigger>
                      <SelectContent>{sim.networkOptions.map((n) => <SelectItem key={n} value={n}>{netName(n)}</SelectItem>)}</SelectContent>
                    </Select>
                    <FieldDescription>{t('sim.network.hint')}</FieldDescription>
                  <Confirm title={t('sim.network.title', { network: next === null ? '' : netName(next) })} body={t('sim.network.hint')} action={t('sim.network.go')} open={next !== null} onOpenChange={(o) => { if (!o) setNext(null) }} onConfirm={() => { if (next !== null) change.mutate(next) }} />
                  </Field>
                )}
              </>
            )}
          </Section>
          {caps.includes('messages') && <Messages />}
        </div>
      </div>
    </Page>
  )
}
