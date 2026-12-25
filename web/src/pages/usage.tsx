import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { Failure, Legend, Loading, Page, Section } from '@/components/bits'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { ViewProps } from '@/components/shell'
import { macLabel, useGet, type Usage, type UsageByDevice } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { LiveSpeed } from './home.tsx'

const RANGES = [7, 30, 60]

/** Hour rows folded into the owner's own calendar days, so a day means their day. */
export function byDay(u: Usage) {
  const days = Array.from({ length: u.days }, (_, i) => { const d = new Date(u.from); d.setDate(d.getDate() + i); return { at: d.getTime(), rx: 0, tx: 0 } })
  for (const r of u.rows) {
    const d = days.findLast((x) => x.at <= r.hour * 3_600_000)
    if (d) { d.rx += r.rx; d.tx += r.tx }
  }
  return days
}

export function UsagePage({ snapshot }: ViewProps) {
  const { t, bytes, date, dir, unit } = useI18n()
  const [days, setDays] = useState(7)
  const usage = useGet<Usage>(`/usage?days=${days}`)
  const devices = useGet<UsageByDevice[]>(`/usage/devices?days=${days}`)
  const rows = usage.data ? byDay(usage.data) : []
  const total = rows.reduce((n, r) => n + r.rx + r.tx, 0)
  const active = rows.filter((r) => r.rx + r.tx > 0).length
  const counted = devices.data?.some((d) => d.rx + d.tx > 0)
  const value = (d: UsageByDevice) => (counted ? d.rx + d.tx : d.online_sec)
  const max = Math.max(1, ...(devices.data ?? []).map(value))

  return (
    <Page
      title={t('nav.usage')} intro={snapshot?.router.family === 'any' ? undefined : t('use.line')}
      actions={<ToggleGroup type="single" variant="outline" value={String(days)} onValueChange={(v) => v && setDays(Number(v))}>{RANGES.map((n) => <ToggleGroupItem key={n} value={String(n)}>{t('use.range', { n })}</ToggleGroupItem>)}</ToggleGroup>}
    >
      <LiveSpeed snapshot={snapshot} />
      {usage.error ? <Failure error={usage.error} retry={() => void usage.refetch()} /> : !usage.data ? <Loading rows={5} /> : total === 0 ? <p className="border-y py-10 text-center text-muted-foreground">{t(snapshot?.router.family === 'any' ? 'use.empty.watch' : 'use.empty')}</p> : (
        <section>
          <p className="mb-4 text-lg font-medium">{t('use.total', { total: bytes(total), n: active, avg: bytes(total / active) })}</p>
          <ChartContainer dir="ltr" className="aspect-auto h-72 w-full" config={{ rx: { label: t('download'), color: 'var(--chart-1)' }, tx: { label: t('upload'), color: 'var(--chart-2)' } }}>
            <BarChart data={rows} barCategoryGap={days > 7 ? '20%' : '38%'}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="at" reversed={dir === 'rtl'} tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} tickFormatter={(v: number) => date(v, days > 7 ? { day: 'numeric', month: 'short' } : { weekday: 'short' })} />
              <YAxis orientation={dir === 'rtl' ? 'right' : 'left'} tickLine={false} axisLine={false} width={62} tickFormatter={(v: number) => bytes(v)} />
              <ChartTooltip cursor={{ fill: 'var(--accent)' }} content={<ChartTooltipContent labelFormatter={(_, p) => date(p[0]?.payload.at as number, { dateStyle: 'medium' })} formatter={(v, k) => <span className="flex w-full justify-between gap-6"><span className="text-muted-foreground">{t(k === 'rx' ? 'download' : 'upload')}</span><strong>{bytes(Number(v))}</strong></span>} />} />
              <Bar dataKey="rx" stackId="a" fill="var(--color-rx)" isAnimationActive={false} />
              <Bar dataKey="tx" stackId="a" fill="var(--color-tx)" isAnimationActive={false} />
            </BarChart>
          </ChartContainer>
          <Legend className="mt-3" items={[['bg-chart-1', t('download')], ['bg-chart-2', t('upload')]]} />
        </section>
      )}
      {!!devices.data?.length && (
        <Section title={t('use.devices')} hint={t(counted ? 'use.devices.data' : 'use.devices.time')}>
          <ul className="divide-y border-y">
            {[...devices.data].sort((a, b) => value(b) - value(a)).map((d) => (
              <li key={d.mac} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-2.5 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_6rem]">
                <span className="truncate font-medium" title={d.name || macLabel(d.mac)}>{d.name || <span className="ltr">{macLabel(d.mac)}</span>}</span>
                <span className="col-span-2 row-start-2 h-2.5 bg-secondary sm:col-span-1 sm:row-start-auto"><span className="block h-full bg-brass" style={{ width: `${(value(d) / max) * 100}%` }} /></span>
                <span className="col-start-2 row-start-1 text-end sm:col-start-auto sm:row-start-auto">{counted ? bytes(value(d)) : unit(d.online_sec / 3600, 'hour', d.online_sec < 36_000 ? 1 : 0)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Page>
  )
}
