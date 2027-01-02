import { LoaderCircle, QrCode, Radar } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { renderSVG } from 'uqr'
import { cn } from 'cn'
import { Confirm, Failure, Loading, Page, Section, signalLevel, useAct } from '@/components/bits'
import { NeedsPassword } from '@/components/routers'
import type { ViewProps } from '@/components/shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { call, post, refresh, useCall, useGet, useLive, type Scan, type Signal, type WifiNetwork } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { AWAY } from '@/lib/pwa'
import { WifiHours } from './router-more.tsx'

/** The format phone cameras read to join a network. */
const joinCode = (ssid: string, password: string | undefined, hidden: boolean | undefined) => {
  const esc = (s: string) => s.replace(/([\\;,":])/g, '\\$1')
  return `WIFI:T:${password ? 'WPA' : 'nopass'};S:${esc(ssid)};${password ? `P:${esc(password)};` : ''}${hidden ? 'H:true;' : ''};`
}

function Share({ network: n, password }: { network: WifiNetwork; password?: string }) {
  const { t } = useI18n()
  return (
    <Dialog>
      <DialogTrigger asChild><Button variant="outline"><QrCode />{t('wifi.share')}</Button></DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{t('wifi.share')}</DialogTitle><DialogDescription>{t('wifi.share.hint', { ssid: n.ssid })}</DialogDescription></DialogHeader>
        {/* Black on white in both themes: cameras need the contrast. */}
        <img alt={t('wifi.share.hint', { ssid: n.ssid })} className="mx-auto w-full max-w-64 bg-white p-3" src={`data:image/svg+xml,${encodeURIComponent(renderSVG(joinCode(n.ssid, password, n.hidden)))}`} />
      </DialogContent>
    </Dialog>
  )
}

/** Some routers call WPA2 by the number of its standard. */
const SECURITY: Record<string, string> = { '11i': 'WPA2', WPAand11i: 'WPA/WPA2' }

function Network({ network: n, canSet }: { network: WifiNetwork; canSet: boolean }) {
  const { t, num } = useI18n()
  const [f, setF] = useState<WifiNetwork>({ ...n, password: undefined })
  const [show, setShow] = useState(false)
  const id = (k: string) => `${n.id}-${k}`
  const patch = Object.fromEntries((['ssid', 'enabled', 'hidden', 'password', 'security', 'channel', 'width', 'powerPct', 'maxClients', 'wps'] as const)
    .filter((k) => f[k] !== undefined && f[k] !== '' && f[k] !== n[k]).map((k) => [k, f[k]]))
  const dirty = Object.keys(patch).length > 0
  const save = useAct(async () => { await call('setWifi', { id: n.id, patch }); await refresh('call:wifi') }, t('saved'))
  const pick = (k: 'security' | 'width' | 'channel', label: string, options: (string | number)[] | undefined, show: (v: string | number) => string = String) => options?.length && n[k] !== undefined ? (
    <Field>
      <FieldLabel htmlFor={id(k)}>{label}</FieldLabel>
      <Select disabled={!canSet} value={String(f[k])} onValueChange={(v) => setF({ ...f, [k]: k === 'channel' ? Number(v) : v })}>
        <SelectTrigger id={id(k)} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{[...new Set([...options, n[k]!])].map((o) => <SelectItem key={o} value={String(o)}>{show(o)}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  ) : null
  const toggle = (k: 'hidden' | 'wps', label: string) => n[k] !== undefined && (
    <Field orientation="horizontal" className="justify-between"><FieldLabel htmlFor={id(k)}>{label}</FieldLabel><Switch id={id(k)} disabled={!canSet} checked={!!f[k]} onCheckedChange={(v) => setF({ ...f, [k]: v })} /></Field>
  )
  const passwordOk = !f.password || f.password.length >= 8

  return (
    <section className="panel flex min-w-0 flex-col gap-5 p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="break-words">{n.ssid}</h2>
          <p className="mt-0.5 flex items-center gap-2 text-muted-foreground">{t(`dev.band.${n.band}`)}{n.guest && <Badge variant="secondary">{t('wifi.guest')}</Badge>}</p>
        </div>
        <Switch aria-label={n.ssid} disabled={!canSet} checked={f.enabled} onCheckedChange={(v) => setF({ ...f, enabled: v })} />
      </div>
      <FieldGroup className={cn('gap-4 transition-opacity duration-150', !f.enabled && 'opacity-60')}>
        <Field><FieldLabel htmlFor={id('ssid')}>{t('wifi.name')}</FieldLabel><Input id={id('ssid')} dir="auto" disabled={!canSet} maxLength={32} value={f.ssid} onChange={(e) => setF({ ...f, ssid: e.target.value })} /></Field>
        <Field data-invalid={!passwordOk || undefined}>
          <FieldLabel htmlFor={id('pw')}>{t('wifi.password')}</FieldLabel>
          <InputGroup>
            <InputGroupInput id={id('pw')} dir="ltr" disabled={!canSet} type={show ? 'text' : 'password'} autoComplete="new-password" aria-invalid={!passwordOk || undefined} placeholder={t('wifi.password.keep')} maxLength={63} value={f.password ?? (show ? n.password ?? '' : '')} onChange={(e) => setF({ ...f, password: e.target.value })} />
            <InputGroupAddon align="inline-end"><InputGroupButton onClick={() => setShow(!show)}>{t(show ? 'hide' : 'show')}</InputGroupButton></InputGroupAddon>
          </InputGroup>
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {pick('security', t('wifi.security'), n.securityOptions, (v) => (/^(open|none)$/i.test(String(v)) ? t('wifi.open') : SECURITY[v] ?? String(v)))}
          {pick('channel', t('wifi.channel'), n.channelOptions, (v) => (Number(v) === 0 ? t('auto') : String(v)))}
          {pick('width', t('wifi.width'), n.widthOptions, (v) => (/^\d/.test(String(v)) ? t('wifi.mhz', { w: `\u2066${String(v).replaceAll('_', '/').replace(/ ?mhz$/i, '')}\u2069` }) : String(v)))}
          {n.maxClients !== undefined && <Field><FieldLabel htmlFor={id('max')}>{t('wifi.max')}</FieldLabel><Input id={id('max')} type="number" min={1} max={128} disabled={!canSet} value={f.maxClients ?? ''} onChange={(e) => setF({ ...f, maxClients: e.target.value ? Number(e.target.value) : undefined })} /></Field>}
        </div>
        {n.powerPct !== undefined && (
          <Field>
            <FieldLabel id={id('power')} className="flex justify-between"><span>{t('wifi.power')}</span><span className="text-muted-foreground">{num(f.powerPct ?? 100)}%</span></FieldLabel>
            <Slider aria-labelledby={id('power')} min={20} max={100} step={20} disabled={!canSet} value={[f.powerPct ?? 100]} onValueChange={([v]) => setF({ ...f, powerPct: v })} />
          </Field>
        )}
        {toggle('hidden', t('wifi.hidden'))}
        {toggle('wps', t('wifi.wps'))}
      </FieldGroup>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-4">
        {canSet && (
          <Confirm title={t('wifi.save.title', { ssid: n.ssid })} body={t('wifi.save.warn')} action={t('save')} onConfirm={() => save.mutate()}>
            <Button disabled={!dirty || save.isPending || !passwordOk || !f.ssid}>{save.isPending && <LoaderCircle className="animate-spin" />}{t('save')}</Button>
          </Confirm>
        )}
        {(n.password || /open|none/i.test(n.security ?? '')) && <Share network={n} password={n.password} />}
      </div>
    </section>
  )
}

function Air() {
  const { t, num } = useI18n()
  const asks = useLive('phone')?.location === false
  const scan = useAct(async () => { if (asks) await (await import('@/lib/phone')).allow('location'); return post<Scan>('/tools/scan') })
  const d = scan.data
  const band = (label: string, rows: Scan['best24'], mine: number | null) => {
    const max = Math.max(1, ...rows.map((r) => r.load))
    const own = (ch: number) => mine !== null && (ch < 14 ? Math.abs(mine - ch) <= 2 : mine >= ch && mine < ch + 16)
    return (
      <div>
        <div className="mb-3 flex items-baseline justify-between gap-3"><h3>{label}</h3>{rows[0] && <span className="text-good">{t('wifi.scan.best', { ch: rows[0].channel })}</span>}</div>
        <ul className="flex flex-col gap-2.5">
          {[...rows].sort((a, b) => a.channel - b.channel).map((r) => (
            <li key={r.channel} className="grid grid-cols-[4.5rem_1fr_7rem] items-center gap-3">
              <span className="flex items-center gap-1.5 font-medium">{r.channel}{own(r.channel) && <Badge variant="outline">{t('wifi.yours')}</Badge>}</span>
              <span className="h-3 bg-secondary"><span className={cn('block h-full', r.channel === rows[0]!.channel ? 'bg-good' : own(r.channel) ? 'bg-warn' : 'bg-chart-3')} style={{ width: `${(r.load / max) * 100}%` }} /></span>
              <span className="text-end text-sm text-muted-foreground">{t('wifi.neighbors', { n: r.neighbors })}</span>
            </li>
          ))}
        </ul>
      </div>
    )
  }
  return (
    <Section title={t('wifi.air')} hint={asks ? `${t('wifi.air.hint')} ${t('wifi.air.why')}` : t('wifi.air.hint')} actions={<Button variant="secondary" disabled={scan.isPending} onClick={() => scan.mutate()}>{scan.isPending ? <LoaderCircle className="animate-spin" /> : <Radar />}{t('wifi.scan')}</Button>}>
      {d && <div className="mt-2 grid grid-cols-1 gap-x-14 gap-y-8 md:grid-cols-2">{band(t('dev.band.2.4'), d.best24, d.own?.band === '2.4' ? d.own.channel : null)}{band(t('dev.band.5'), d.best5, d.own?.band === '5' ? d.own.channel : null)}</div>}
    </Section>
  )
}

function Walk() {
  const { t, has, list, mbps } = useI18n()
  const [on, setOn] = useState(false)
  const [range, setRange] = useState<{ min: number; max: number } | null>(null)
  const { data: s } = useGet<Signal | null>('/tools/signal', { enabled: on, every: on ? 1500 : undefined })
  useEffect(() => { if (on && s) setRange((r) => ({ min: Math.min(r?.min ?? 0, s.rssi), max: Math.max(r?.max ?? -120, s.rssi) })) }, [on, s])
  const pos = (rssi: number) => Math.max(0, Math.min(100, ((rssi + 90) / 60) * 100))
  const level = s ? signalLevel(s.rssi) : null, band = `dev.band.${s?.band}`
  const reading = useRef<HTMLDivElement>(null), shown = on && !!level && !!range
  useEffect(() => { if (shown) reading.current?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) }, [shown])
  return (
    <Section title={t('wifi.walk')} hint={t(AWAY ? 'wifi.walk.hint.phone' : 'wifi.walk.hint')} actions={<Button variant={on ? 'outline' : 'secondary'} onClick={() => { if (!on) setRange(null); setOn(!on) }}>{t(on ? 'wifi.walk.stop' : 'wifi.walk.start')}</Button>}>
      {on && s === null && <p className="text-muted-foreground">{t(AWAY ? 'wifi.walk.none.phone' : 'wifi.walk.none')}</p>}
      {s && level && range && (
        <div ref={reading} className="flex flex-col gap-3" aria-live="polite">
          <p className="flex flex-wrap items-baseline justify-between gap-x-6"><strong className={cn('text-xl', level === 'weak' ? 'text-warn' : 'text-good')}>{t(`wifi.q.${level}`)}</strong><span>{list([`${s.rssi} dBm`, `${s.quality}%`, ...(has(band) ? [t(band)] : []), ...(s.linkMbps ? [mbps(s.linkMbps * 1e6)] : [])])}</span></p>
          <div className="relative h-5 bg-secondary">
            <div className="absolute inset-y-0 bg-brass-soft" style={{ insetInlineStart: `${pos(range.min)}%`, width: `${pos(range.max) - pos(range.min)}%` }} />
            <div className={cn('h-full transition-[width] duration-250 ease-out', level === 'weak' ? 'bg-warn' : 'bg-good')} style={{ width: `${pos(s.rssi)}%` }} />
          </div>
          <p className="text-sm text-muted-foreground">{t('wifi.walk.range', range)}</p>
          <p>{t(`wifi.tip.${level}`)}</p>
        </div>
      )}
    </Section>
  )
}

export function Wifi({ snapshot }: ViewProps) {
  const { t } = useI18n()
  const caps = snapshot?.capabilities ?? []
  const wifi = useCall<WifiNetwork[]>('wifi', caps.includes('wifi'))
  return (
    <Page title={t('nav.wifi')}>
      <NeedsPassword what="wifi" />
      {!snapshot && <Loading rows={6} />}
      {caps.includes('wifi') && (wifi.error ? <Failure error={wifi.error} retry={() => void wifi.refetch()} /> : wifi.data
        ? <div className="grid items-stretch gap-5 lg:grid-cols-2">{wifi.data.map((n) => <Network key={`${n.id}:${JSON.stringify(n)}`} network={n} canSet={caps.includes('setWifi')} />)}</div>
        : <Loading rows={6} />)}
      {caps.includes('wifiHours') && caps.includes('setWifiHours') && <WifiHours />}
      <Air />
      <Walk />
    </Page>
  )
}
