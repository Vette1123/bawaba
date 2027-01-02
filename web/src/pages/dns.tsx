import { LoaderCircle, Plus } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { cn } from 'cn'
import { Failure, Page, Section, useAct } from '@/components/bits'
import type { ViewProps } from '@/components/shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Progress } from '@/components/ui/progress'
import { toast } from 'sonner'
import { APP, call, post, refresh, useCall, useGet, useLive, type DnsFilter, type DnsPreset, type DnsResult, type LanSettings } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { AWAY } from '@/lib/pwa'
import { useWatching } from '@/components/routers'
import { askPassword } from '@/lib/route'
import { blocks, FILTERS, suits } from '../../../server/dns-filters.ts'

/** Speed is not a choice here because it always counts: the fastest service that does everything ticked is the one recommended. */
export function DnsWants({ value, onChange, own }: { value: DnsFilter[]; onChange: (v: DnsFilter[]) => void; own?: boolean }) {
  const { t, list } = useI18n()
  const { data } = useGet<{ presets: DnsPreset[] }>('/dns')
  const match = data?.presets.filter((p) => suits(p.id, value)) ?? []
  return (
    <FieldSet className="@container w-full gap-3">
      <FieldLegend className="mb-3 text-lg font-semibold">{t('dns.want')}</FieldLegend>
      <FieldDescription>{t(own ? 'dns.want.mac' : 'dns.want.hint')}</FieldDescription>
      <div className="grid gap-2 @xl:grid-cols-3">
        {FILTERS.map((f) => (
          <FieldLabel key={f} htmlFor={`want-${f}`} className="transition-colors duration-150 has-data-checked:border-brass has-data-checked:bg-brass/10">
            <Field orientation="horizontal">
              <Checkbox id={`want-${f}`} checked={value.includes(f)} onCheckedChange={(on) => onChange(FILTERS.filter((x) => (x === f ? on === true : value.includes(x))))} />
              <FieldContent><FieldTitle>{t(`dns.want.${f}`)}</FieldTitle><FieldDescription>{t(`dns.want.${f}.hint`)}</FieldDescription></FieldContent>
            </Field>
          </FieldLabel>
        ))}
      </div>
      <p role="status" className="min-h-10 text-sm text-muted-foreground">{match.length > 0 && (value.length ? t('dns.want.some', { list: list(match.map((p) => p.name)) }) : t('dns.want.none', { n: match.length }))}</p>
    </FieldSet>
  )
}

type Row = Partial<DnsResult> & Pick<DnsResult, 'id' | 'name' | 'kind' | 'ips'>
interface Tick { result: DnsResult; done: number; total: number }

function Racer({ row: r, max, current, best, onUse, busy, label }: { row: Row; max: number; current: boolean; best: boolean; onUse: () => void; busy: boolean; label: string }) {
  const { t, ms, list } = useI18n()
  const tested = r.lossPct !== undefined
  const dead = tested && (r.score === null || r.score === undefined)
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 py-3.5 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(6.5rem,max-content)]">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words font-medium">{r.id === 'router' ? t('dns.router') : r.name}</span>
          {best && <Badge>{t('dns.best')}</Badge>}
          {current && <Badge variant="outline">{t('dns.current')}</Badge>}
        </p>
        <p className="text-sm text-muted-foreground"><span className="ltr">{r.ips[0]}</span> · {blocks(r.id).length ? t('dns.blocks', { list: list(blocks(r.id).map((b) => t(`dns.blocks.${b}`))) }) : t(`dns.kind.${r.kind as 'isp' | 'fast' | 'custom'}`)}</p>
      </div>
      <div className="col-span-2 row-start-2 md:col-span-1 md:row-start-auto">
        {tested && !dead && (
          <>
            <div className="flex items-center gap-3">
              <span className="h-3 flex-1 bg-secondary"><span className={cn('block h-full origin-left transition-[width] duration-250 ease-out rtl:origin-right', best ? 'bg-brass' : 'bg-chart-3')} style={{ width: `${Math.max(3, (r.score! / max) * 100)}%` }} /></span>
              <strong className="min-w-14 text-end">{ms(r.score)}</strong>
            </div>
            <p className="mt-1 flex flex-wrap gap-x-4 text-sm text-muted-foreground">
              <span>{t('dns.cached')} {ms(r.cachedMs)}</span><span>{t('dns.uncached')} {ms(r.uncachedMs)}</span><span>{t('dns.connect')} {ms(r.connectMs)}</span>
              {!!r.lossPct && <span className="text-warn">{t('dns.loss', { n: r.lossPct })}</span>}
            </p>
          </>
        )}
        {dead && <p className="text-sm text-bad">{t('dns.dead')}</p>}
      </div>
      <div className="col-start-2 row-start-1 flex justify-end md:col-start-auto md:row-start-auto">
        {!current && !dead && <Button variant={best ? 'default' : 'secondary'} disabled={busy} onClick={onUse}>{label}</Button>}
      </div>
    </li>
  )
}

export function Dns({ state, snapshot }: ViewProps) {
  const { t, ago } = useI18n()
  const { data, error, refetch } = useGet<{ presets: DnsPreset[]; last: { at: number; data: DnsResult[] } | null }>('/dns')
  const caps = snapshot?.capabilities ?? []
  const lan = useCall<LanSettings>('lan', caps.includes('lan'))
  // A router whose DNS cannot be changed from here still leaves this Mac's own. Android lets no app change a phone's.
  const own = !caps.includes('setLan') && !AWAY && !APP
  const mac = useGet<{ service: string; servers: string[] } | null>('/mac-dns', { enabled: !APP })
  const tick = useLive('dns') as Tick | undefined
  const [live, setLive] = useState<DnsResult[]>([])
  // Ticks show at once: waiting for the server would make a second quick tick drop the first.
  const [picked, setPicked] = useState<DnsFilter[] | null>(null)
  const want = picked ?? state.settings.dnsFilters
  const saveSettings = useAct(async (s: Record<string, unknown>) => { await post('/settings', s); await refresh('/state', '/assistant') })
  const test = useAct(async () => { setLive([]); await post('/dns/test'); await refresh('/dns') })
  useEffect(() => { if (test.isPending && tick?.result) setLive((l) => (l.some((x) => x.id === tick.result.id) ? l : [...l, tick.result])) }, [tick, test.isPending])

  const watching = useWatching() === 'password'
  const use = useAct(async (r: Row) => {
    if (own) { await post('/mac-dns', { ips: r.id === 'router' ? [] : r.ips.slice(0, 2) }); return refresh('/mac-dns') }
    if (!caps.includes('setLan')) return
    await call('setLan', r.id === 'router' ? { dnsAuto: true } : { dnsAuto: false, dns: r.ips.slice(0, 2) })
    await refresh('call:lan')
  }, (r) => { const name = r.id === 'router' ? t('dns.router') : r.name; if (own) return t('dns.mac.applied', { name }); if (caps.includes('setLan')) return t('dns.applied', { name }); if (watching) toast.info(t('dns.sign'), { duration: 12_000, action: { label: t('rt.watch.sign'), onClick: () => askPassword() } }); else toast.info(t('dns.manual', { ips: r.ips.join(', ') }), { duration: 12_000 }); return undefined })

  const follow = useAct(async () => { await post('/mac-dns', { ips: [] }); await refresh('/mac-dns') }, t('dns.mac.applied', { name: t('dns.router') }))

  const results = test.isPending ? live : data?.last?.data ?? []
  const known: Row[] = [
    ...(state.active ? [{ id: 'router', name: 'Router automatic', kind: 'isp' as const, ips: [snapshot?.router.host ?? ''] }] : []),
    ...(data?.presets ?? []).map((p) => ({ ...p, ips: p.ips.filter((x): x is string => !!x) })),
    ...state.settings.customDns.map((c, i) => ({ id: `custom-${i}`, kind: 'custom' as const, ...c })),
  ]
  const rows = known.map((k) => ({ ...results.find((r) => r.id === k.id), ...k })).sort((a, b) => (a.score ?? 9e9) - (b.score ?? 9e9))
  const fits = (r: Row) => suits(r.id, want)
  const best = test.isPending ? undefined : rows.find((r) => fits(r) && r.score != null && (r.lossPct ?? 0) < 20)
  const max = Math.max(1, ...rows.map((r) => r.score ?? 0))
  const isCurrent = (r: Row) => own ? !!mac.data && (mac.data.servers.length ? r.id !== 'router' && r.ips.includes(mac.data.servers[0]!) : r.id === 'router') : !!lan.data && (lan.data.dnsAuto || !lan.data.dns.length ? r.id === 'router' : r.id !== 'router' && r.ips.includes(lan.data.dns[0]!))

  return (
    <Page title={t('dns.title')} intro={t('dns.intro')}>
      <div className="flex flex-col items-start gap-4">
        <DnsWants own={own} value={want} onChange={(dnsFilters) => { setPicked(dnsFilters); saveSettings.mutate({ dnsFilters }, { onError: () => setPicked(null) }) }} />
        <Button size="lg" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending && <LoaderCircle className="animate-spin" />}{t('dns.test')}</Button>
      </div>
      {error && !data && <Failure error={error} retry={() => void refetch()} />}
      {!own && !AWAY && !APP && !!mac.data?.servers.length && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y py-3">
          <span className="min-w-0 max-w-[62ch] flex-1">{t('dns.mac.own', { ips: mac.data.servers.join(', ') })}</span>
          <Button variant="outline" disabled={follow.isPending} onClick={() => follow.mutate()}>{t('dns.mac.follow')}</Button>
        </p>
      )}
      <section>
        {test.isPending
          ? <div role="status" className="mb-3 flex flex-col gap-2"><p>{t('dns.testing', { done: live.length, total: tick?.total ?? known.length })}</p><Progress value={(live.length / (tick?.total ?? known.length)) * 100} /></div>
          : <p className="mb-2 text-muted-foreground">{data?.last ? t('dns.last', { time: ago(data.last.at) }) : data && t('dns.never')}</p>}
        <ul className="divide-y border-y">
          {rows.filter(fits).map((r) => <Racer key={r.id} row={r} max={max} current={isCurrent(r)} best={r.id === best?.id} busy={use.isPending} label={t(own ? 'dns.use.mac' : 'dns.use')} onUse={() => use.mutate(r)} />)}
        </ul>
        <ul className="divide-y border-b">
          {rows.filter((r) => !fits(r)).map((r) => <Racer key={r.id} row={r} max={max} current={isCurrent(r)} best={false} busy={use.isPending} label={t(own ? 'dns.use.mac' : 'dns.use')} onUse={() => use.mutate(r)} />)}
        </ul>
      </section>
      <div className="grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-2">
        <Custom list={state.settings.customDns} save={(customDns) => saveSettings.mutateAsync({ customDns })} />
        <Lookup />
      </div>
    </Page>
  )
}

function Custom({ list, save }: { list: { name: string; ips: string[] }[]; save: (l: { name: string; ips: string[] }[]) => Promise<unknown> }) {
  const { t } = useI18n()
  const [f, setF] = useState({ name: '', a: '', b: '' })
  const add = (e: FormEvent) => {
    e.preventDefault()
    void save([...list, { name: f.name, ips: [f.a, f.b].map((x) => x.trim()).filter(Boolean) }]).then(() => setF({ name: '', a: '', b: '' }), () => {})
  }
  const ip = '\\d{1,3}(\\.\\d{1,3}){3}'
  return (
    <Section title={t('dns.custom')}>
      {list.length > 0 && <ul className="divide-y border-y">{list.map((c, i) => <li key={i} className="flex items-center justify-between gap-3 py-2"><span className="min-w-0 break-words">{c.name} <span className="ltr text-sm text-muted-foreground">{c.ips.join(', ')}</span></span><Button variant="ghost" size="sm" onClick={() => void save(list.filter((_, j) => j !== i)).catch(() => {})}>{t('remove')}</Button></li>)}</ul>}
      <form onSubmit={add}>
        <FieldGroup className="gap-4">
          <Field><FieldLabel htmlFor="cn">{t('dns.custom.name')}</FieldLabel><Input id="cn" required maxLength={40} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field><FieldLabel htmlFor="c1">{t('dns.custom.first')}</FieldLabel><Input id="c1" dir="ltr" required pattern={ip} value={f.a} onChange={(e) => setF({ ...f, a: e.target.value })} /></Field>
            <Field><FieldLabel htmlFor="c2">{t('dns.custom.second')}</FieldLabel><Input id="c2" dir="ltr" pattern={ip} value={f.b} onChange={(e) => setF({ ...f, b: e.target.value })} /></Field>
          </div>
          <Button type="submit" variant="secondary" className="self-start"><Plus />{t('add')}</Button>
        </FieldGroup>
      </form>
    </Section>
  )
}

function Lookup() {
  const { t, ms } = useI18n()
  const [host, setHost] = useState('')
  const run = useAct(() => post<{ ms: number; a: { address: string }[] | null; aaaa: string[] | null; mx: { exchange: string }[] | null; ns: string[] | null; txt: string[] | null }>('/tools/lookup', { host }))
  const d = run.data
  const records = d ? [...(d.a ?? []).map((r) => ['A', r.address]), ...(d.aaaa ?? []).map((v) => ['AAAA', v]), ...(d.mx ?? []).map((r) => ['MX', r.exchange]), ...(d.ns ?? []).map((v) => ['NS', v]), ...(d.txt ?? []).map((v) => ['TXT', v])] : []
  return (
    <Section title={t('dns.lookup')}>
      <form onSubmit={(e) => { e.preventDefault(); run.mutate() }}>
        <InputGroup>
          <InputGroupInput dir="ltr" required aria-label={t('tool.site')} placeholder="example.com" autoCapitalize="none" value={host} onChange={(e) => setHost(e.target.value)} />
          <InputGroupAddon align="inline-end"><InputGroupButton type="submit" disabled={run.isPending}>{t('dns.lookup.go')}</InputGroupButton></InputGroupAddon>
        </InputGroup>
      </form>
      {d && (records.length
        ? <ul className="divide-y border-y">{records.map(([type, value], i) => <li key={i} className="flex gap-4 py-2"><span className="w-14 shrink-0 text-muted-foreground">{type}</span><span className="ltr min-w-0 break-all">{value}</span></li>)}<li className="py-2 text-sm text-muted-foreground">{ms(d.ms)}</li></ul>
        : <p className="text-muted-foreground">{t('dns.lookup.none')}</p>)}
    </Section>
  )
}
