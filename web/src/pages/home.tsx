import { ArrowDown, ArrowUp, PictureInPicture2 } from 'lucide-react'
import { contact, Facts, Failure, Loading, Rates, Section, useAct } from '@/components/bits'
import { DeviceName } from '@/components/device'
import { FindingRow } from '@/components/finding'
import { Gate } from '@/components/gate'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { post, refresh, useGet, type AssistantState, type Health, type Snapshot, type Usage } from '@/lib/api'
import { lineState, typicalMs } from '@/lib/gate'
import { useI18n } from '@/lib/i18n'
import { useTrail } from '@/lib/live'
import { AWAY } from '@/lib/pwa'
import { askPassword, href } from '@/lib/route'
import { useCheckup } from './assistant.tsx'
import { useFloat } from './mini.tsx'

export function useToday() {
  const u = useGet<Usage>('/usage?days=1', { every: 60_000 })
  return u.data?.rows.reduce((n, r) => ({ rx: n.rx + r.rx, tx: n.tx + r.tx }), { rx: 0, tx: 0 })
}

/** Live download and upload with the last few minutes behind them. */
export function LiveSpeed({ snapshot }: { snapshot: Snapshot | null }) {
  const { t, mbps } = useI18n()
  const trail = useTrail()
  if (snapshot?.wan?.rxBps === undefined) return null
  const max = Math.max(1e6, ...trail.map((p) => Math.max(p.rx, p.tx)))
  const path = (k: 'rx' | 'tx') => trail.map((p, i) => `${i ? 'L' : 'M'}${((i + 60 - trail.length) / 59) * 100} ${30 - (p[k] / max) * 28}`).join(' ')
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <span className="inline-flex items-center gap-1.5"><ArrowDown className="size-4 text-brass" aria-label={t('download')} /><strong>{mbps(snapshot.wan.rxBps)}</strong></span>
        <span className="inline-flex items-center gap-1.5"><ArrowUp className="size-4 text-jade" aria-label={t('upload')} /><strong>{mbps(snapshot.wan.txBps ?? 0)}</strong></span>
      </div>
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-12 w-full border-b rtl:-scale-x-100" aria-hidden>
        <path d={path('tx')} fill="none" className="stroke-jade" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        <path d={path('rx')} fill="none" className="stroke-brass" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  )
}

export function Home({ state: app, snapshot: s }: ViewProps) {
  const { t, ago, bytes, duration, num, ms, mbps } = useI18n()
  const health = useGet<Health>('/health?hours=24', { every: 60_000 })
  const assistant = useGet<AssistantState>('/assistant')
  const today = useToday()
  const checkup = useCheckup()
  const float = useFloat()
  const signIn = useAct(async () => {
    const r = app.routers.find((x) => x.id === app.active)
    if (s?.error?.code === 'unsure') return askPassword(r?.id)
    // The router only ended the session. With the password saved, one tap is enough.
    try { await (s?.error?.code === 'expired' && r?.saved && !r.refused ? post('/connect-saved', { id: r.id }) : post('/disconnect')) } finally { await refresh('/state') }
  })
  const report = assistant.data?.report
  const todo = report?.findings.filter((f) => f.level !== 'good') ?? []
  const online = s?.devices.filter((d) => d.online) ?? []
  const state = health.data ? lineState(health.data) : 'starting'
  const l = s?.line

  return (
    <div className="flex flex-col gap-10">
      <section>
        <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-[1.85rem]">{t(s?.error ? contact(s.error) : `home.${state}`)}</h1>
            <p className="mt-1 text-muted-foreground">{t('home.gate')}</p>
            {s?.error && ['home.router_signin', 'connect.unsure'].includes(contact(s.error)) && (AWAY
              ? <p className="mt-3">{t('home.signin.away')}</p>
              : <Button className="mt-3" disabled={signIn.isPending} onClick={() => signIn.mutate()}>{t('home.signin')}</Button>)}
          </div>
          {float && <Button variant="outline" className="max-sm:hidden" onClick={float}><PictureInPicture2 />{t('mini.float')}</Button>}
        </div>
        {health.data ? <Gate health={health.data} /> : health.error ? <Failure error={health.error} retry={() => void health.refetch()} /> : <Skeleton className="h-64" />}
      </section>

      <div className="grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <Section
          title={t('nav.assistant')}
          hint={report ? `${t('as.score', { n: report.score })}. ${t('as.checked', { time: ago(report.at) })}` : assistant.data && t('home.assistant.never')}
          actions={report ? <Button variant="ghost" asChild><a href={href('assistant')}>{t('home.assistant.more')}</a></Button> : assistant.data && checkup.button}
        >
          {assistant.isPending && <Loading />}
          {report && (todo.length
            ? <ul className="divide-y border-y">{todo.slice(0, 3).map((f) => <FindingRow key={f.key} finding={f} compact />)}</ul>
            : <p className="border-y py-4">{t('home.assistant.clear')}</p>)}
          {checkup.running && checkup.progress}
        </Section>

        <Section title={t(s?.error ? 'home.before' : 'home.now')}>
          {!s?.error && <LiveSpeed snapshot={s} />}
          {s ? (
            <Facts rows={[
              [t('home.line'), l?.downKbps && <Rates down={mbps(l.downKbps * 1000)} up={mbps((l.upKbps ?? 0) * 1000)} />],
              [t('home.latency.now'), health.data && typicalMs(health.data) !== null && ms(health.data.points.at(-1)?.net)],
              [t('home.noise'), l?.snrDownDb !== undefined && <span className="ltr">{num(l.snrDownDb, 1)} dB</span>, l?.snrDownDb !== undefined && l.snrDownDb < 6 ? 'warn' : undefined],
              [t('home.fiber'), l?.rxPowerDbm !== undefined && <span className="ltr">{num(l.rxPowerDbm, 1)} dBm</span>, l?.rxPowerDbm !== undefined && (l.rxPowerDbm < -27 || l.rxPowerDbm > -8) ? 'warn' : undefined],
              [t('home.today'), today && today.rx + today.tx > 0 && bytes(today.rx + today.tx)],
              [t('home.uptime'), s.info?.uptimeSec && duration(s.info.uptimeSec)],
              [t('home.load'), s.info?.memPct !== undefined && t('home.load.value', { cpu: s.info.cpuPct ?? null, mem: s.info.memPct }), (s.info?.memPct ?? 0) >= 90 ? 'warn' : undefined],
            ].map((r) => (r[1] === false ? [r[0], null] : r)) as Parameters<typeof Facts>[0]['rows']} />
          ) : <Loading rows={5} />}
        </Section>
      </div>

      <Section title={`${t('home.online')}: ${num(online.length)}`} actions={<Button variant="ghost" asChild><a href={href('devices')}>{t('home.devices.more')}</a></Button>}>
        <ul className="grid border-t sm:grid-cols-2 sm:gap-x-14 lg:grid-cols-3">
          {online.slice(0, 6).map((d) => (
            <li key={d.mac} className="flex min-w-0 items-center justify-between gap-3 border-b py-3">
              <DeviceName device={d} />
            </li>
          ))}
        </ul>
      </Section>
    </div>
  )
}
