import { ChevronDown, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { cn } from 'cn'
import { CopyButton, Facts, Failure, Legend, Page, Rates, Section, useAct } from '@/components/bits'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { get, post, refresh, useGet, useLive, type Health, type PingStats, type Snapshot, type SpeedResult, type Verdict } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

const Spin = ({ on }: { on: boolean }) => (on ? <LoaderCircle className="animate-spin" /> : null)

function Check() {
  const { t, has, ms } = useI18n()
  const run = useAct(() => post<{ gateway: PingStats; internet: PingStats; verdict: Verdict }>('/tools/check'))
  const d = run.data
  const tip = d && `tool.tip.${d.verdict}`
  const max = Math.max(60, d?.gateway.avgMs ?? 0, d?.internet.avgMs ?? 0)
  const leg = (label: string, p: PingStats, bad: boolean) => (
    <li className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="h-3 bg-secondary"><span className={cn('block h-full', bad ? 'bg-warn' : 'bg-good')} style={{ width: `${p.avgMs === null ? 100 : Math.max(2, (p.avgMs / max) * 100)}%` }} /></span>
      <span className="min-w-20 text-end font-medium">{p.avgMs === null ? t('tool.lossy', { n: p.lossPct }) : <>{ms(p.avgMs)}{p.lossPct > 0 && <span className="text-warn"> · {t('tool.lossy', { n: p.lossPct })}</span>}</>}</span>
    </li>
  )
  return (
    <Section title={t('tool.check')} hint={t('tool.check.hint')} actions={<Button disabled={run.isPending} onClick={() => run.mutate()}><Spin on={run.isPending} />{t('tool.run')}</Button>}>
      {d && (
        <div aria-live="polite" className="flex flex-col gap-4 border-y py-4">
          <div><h3 className="text-lg">{t(`tool.v.${d.verdict}`)}</h3>{tip && has(tip) && <p className="mt-1 text-muted-foreground">{t(tip)}</p>}</div>
          <ul className="flex flex-col gap-2.5">
            {leg(t('tool.torouter'), d.gateway, d.verdict === 'wifi' || d.verdict === 'router_down')}
            {leg(t('tool.tonet'), d.internet, d.verdict === 'line' || d.verdict === 'offline')}
          </ul>
        </div>
      )}
    </Section>
  )
}

function Speed({ snapshot }: { snapshot: Snapshot | null }) {
  const { t, num, ms, ago, mbps, mbpsUnit } = useI18n()
  const past = useGet<SpeedResult[]>('/speed')
  const run = useAct(async () => { const r = await post<SpeedResult>('/speed'); await refresh('/speed'); return r })
  const live = useLive('speed') as { phase: 'latency' | 'download' | 'upload'; mbps?: number } | undefined
  const last = run.isPending ? undefined : past.data?.[0]
  const sync = (snapshot?.line?.downKbps ?? 0) / 1000
  const mb = (n: number) => <><span className="text-2xl font-semibold">{num(n, n < 10 ? 1 : 0)}</span> <span className="text-muted-foreground">{mbpsUnit}</span></>
  return (
    <Section title={t('tool.speed')} hint={t('tool.speed.hint')} actions={<Button disabled={run.isPending} onClick={() => run.mutate()}><Spin on={run.isPending} />{t('tool.speed.go')}</Button>}>
      {run.isPending && (
        <div role="status" className="border-y py-4">
          <p className="text-muted-foreground">{t(`tool.speed.${live?.phase ?? 'latency'}`)}…</p>
          <p className="mt-1 h-9">{live?.mbps ? mb(live.mbps) : null}</p>
        </div>
      )}
      {last && (
        <div className="border-y">
          <div className="grid grid-cols-2 gap-4 py-4">
            <div><p className="text-sm text-muted-foreground">{t('download')}</p><p>{mb(last.downMbps)}</p>{sync > 0 && <p className="text-sm text-muted-foreground">{t('tool.speed.of', { p: Math.round((last.downMbps / sync) * 100), sync: num(sync) })}</p>}</div>
            <div><p className="text-sm text-muted-foreground">{t('upload')}</p><p>{mb(last.upMbps)}</p></div>
          </div>
          <Facts className="border-t" rows={[
            [t('home.latency'), ms(last.idleMs)],
            [t('tool.speed.busy'), last.loadedMs === null ? null : `${ms(last.loadedMs)}${last.grade ? `. ${t('tool.speed.grade', { g: last.grade })}` : ''}`],
          ]} />
        </div>
      )}
      {(past.data?.length ?? 0) > 1 && (
        <details className="group">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"><ChevronDown className="size-4 transition-transform duration-150 group-open:rotate-180" />{t('tool.speed.history')}</summary>
          <ul className="mt-1 divide-y">
            {past.data!.slice(1, 11).map((r) => <li key={r.at} className="flex justify-between gap-4 py-2"><span className="text-muted-foreground">{ago(r.at)}</span><Rates down={mbps(r.downMbps * 1e6)} up={mbps(r.upMbps * 1e6)} /></li>)}
          </ul>
        </details>
      )}
    </Section>
  )
}

/** What a WE agent asks for, in Arabic, ready to paste or read out. No address or name in it. */
function lineReport(s: Snapshot | null, h: Health | undefined) {
  const l = s?.line
  const time = (at: number) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }).format(at)
  const nets = h?.points.flatMap((p) => (p.net === null ? [] : [p.net])) ?? []
  return [
    'تقرير حالة الخط',
    s && `الراوتر: ${s.router.model}`,
    l?.downKbps && `سرعة الخط: ${Math.round(l.downKbps / 1000)} تحميل / ${((l.upKbps ?? 0) / 1000).toFixed(1)} رفع ميجابت`,
    l?.snrDownDb !== undefined && `هامش الضوضاء: ${l.snrDownDb} dB`,
    l?.attenuationDownDb !== undefined && `الفقد: ${l.attenuationDownDb} dB`,
    l?.crcDown !== undefined && `أخطاء CRC: ${l.crcDown}`,
    l?.rxPowerDbm !== undefined && `إشارة الفايبر: ${l.rxPowerDbm} dBm`,
    nets.length > 0 && `متوسط الاستجابة: ${Math.round(nets.reduce((a, b) => a + b, 0) / nets.length)} ms`,
    `عدد الانقطاعات المسجلة: ${h?.outages.length ?? 0}`,
    ...(h?.outages ?? []).slice(0, 20).map((o) => `- ${time(o.at - o.minutes * 60_000)} لمدة ${o.minutes} دقيقة`),
  ].filter(Boolean).join('\n')
}

function History({ snapshot }: { snapshot: Snapshot | null }) {
  const { t, date, dir, ms } = useI18n()
  const [hours, setHours] = useState(24)
  const { data, error, refetch } = useGet<Health>(`/health?hours=${hours}`)
  return (
    <Section
      title={t('tool.health')} hint={t('tool.health.hint')} className="lg:col-span-2"
      actions={<><CopyButton label={t('tool.report')} text={async () => lineReport(snapshot, await get<Health>('/health?hours=168'))} />
        <ToggleGroup type="single" variant="outline" value={String(hours)} onValueChange={(v) => v && setHours(Number(v))}><ToggleGroupItem value="24">{t('tool.health.day')}</ToggleGroupItem><ToggleGroupItem value="168">{t('tool.health.week')}</ToggleGroupItem></ToggleGroup></>}
    >
      {error && <Failure error={error} retry={() => void refetch()} />}
      {data && !data.points.length && <p className="border-y py-10 text-center text-muted-foreground">{t('tool.health.empty')}</p>}
      {!!data?.points.length && (<>
        <ChartContainer dir="ltr" className="aspect-auto h-56 w-full" config={{ net: { label: t('tool.tonet'), color: 'var(--chart-1)' }, gw: { label: t('tool.torouter'), color: 'var(--chart-2)' } }}>
          <AreaChart data={data.points}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="at" type="number" domain={['dataMin', 'dataMax']} reversed={dir === 'rtl'} tickLine={false} axisLine={false} minTickGap={48} tickMargin={8} tickFormatter={(v: number) => date(v, hours > 24 ? { weekday: 'short', hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' })} />
            <YAxis orientation={dir === 'rtl' ? 'right' : 'left'} tickLine={false} axisLine={false} width={64} tickFormatter={(v: number) => ms(v)} />
            <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, p) => date(p[0]?.payload.at as number, { weekday: 'short', hour: 'numeric', minute: '2-digit' })} formatter={(v, k) => <span className="flex w-full justify-between gap-6"><span className="text-muted-foreground">{t(k === 'net' ? 'tool.tonet' : 'tool.torouter')}</span><strong>{ms(Number(v))}</strong></span>} />} />
            <Area dataKey="net" type="linear" stroke="var(--color-net)" fill="var(--color-net)" fillOpacity={0.14} strokeWidth={1.75} isAnimationActive={false} />
            <Area dataKey="gw" type="linear" stroke="var(--color-gw)" fill="var(--color-gw)" fillOpacity={0.1} strokeWidth={1.75} isAnimationActive={false} />
          </AreaChart>
        </ChartContainer>
        <Legend items={[['bg-chart-1', t('tool.tonet')], ['bg-chart-2', t('tool.torouter')]]} />
      </>)}
      {!!data?.points.length && (
        <div>
          <h3>{t('tool.outages')}</h3>
          {data.outages.length ? <ul className="mt-1 divide-y">{data.outages.slice(0, 12).map((o) => <li key={o.at} className="py-2">{t(o.going ? 'tool.outage.going' : 'tool.outage.row', { time: date(o.going ? o.at - o.minutes * 60_000 : o.at, { weekday: 'short', hour: 'numeric', minute: '2-digit' }), n: o.minutes })}</li>)}</ul> : <p className="mt-1 text-muted-foreground">{t('tool.outages.none')}</p>}
        </div>
      )}
    </Section>
  )
}

function Trace() {
  const { t, num, ms } = useI18n()
  const [host, setHost] = useState('')
  const run = useAct(() => post<{ hop: number; ip: string | null; ms: number | null }[]>('/tools/trace', { host }))
  return (
    <Section title={t('tool.trace')} hint={t('tool.trace.hint')}>
      <form onSubmit={(e) => { e.preventDefault(); run.mutate() }}>
        <InputGroup>
          <InputGroupInput dir="ltr" required aria-label={t('tool.site')} placeholder="youtube.com" autoCapitalize="none" value={host} onChange={(e) => setHost(e.target.value)} />
          <InputGroupAddon align="inline-end"><InputGroupButton type="submit" disabled={run.isPending}><Spin on={run.isPending} />{t('tool.trace.go')}</InputGroupButton></InputGroupAddon>
        </InputGroup>
      </form>
      {run.data && <ol className="divide-y border-y">{run.data.map((h) => <li key={h.hop} className="grid grid-cols-[2rem_1fr_auto] gap-3 py-2"><span className="text-muted-foreground">{num(h.hop)}</span><span className={cn('min-w-0 truncate', h.ip ? 'ltr' : 'text-muted-foreground')}>{h.ip ?? t('tool.hop.silent')}</span><span>{h.ms !== null && ms(h.ms)}</span></li>)}</ol>}
      {run.data?.some((h) => h.ip && h.ms === null) && <p className="mt-3 text-sm text-muted-foreground">{t('tool.trace.quiet')}</p>}
    </Section>
  )
}

function Internet() {
  const { t, num } = useI18n()
  const ip = useAct(async () => {
    const [seen, mtu] = await Promise.all([get<{ ip: string; country: string; edge: string } | null>('/tools/public-ip'), post<number | null>('/tools/mtu')])
    return { seen, mtu }
  })
  const d = ip.data
  return (
    <Section title={t('tool.internet')} actions={<Button variant="secondary" disabled={ip.isPending} onClick={() => ip.mutate()}><Spin on={ip.isPending} />{t('tool.measure')}</Button>}>
      {d && <Facts className="border-y" rows={[
        [t('tool.ip'), d.seen && <span className="ltr">{d.seen.ip}</span>],
        [t('tool.edge'), d.seen?.edge],
        [t('tool.mtu'), d.mtu && `${num(d.mtu)}${d.mtu === 1492 ? `. ${t('tool.mtu.ok')}` : ''}`],
      ]} />}
    </Section>
  )
}

export function Tools({ snapshot }: ViewProps) {
  const { t } = useI18n()
  return (
    <Page title={t('nav.tools')}>
      <div className="grid grid-cols-1 gap-x-14 gap-y-12 lg:grid-cols-2">
        <Check />
        <Speed snapshot={snapshot} />
        <History snapshot={snapshot} />
        <Trace />
        <Internet />
      </div>
    </Page>
  )
}
