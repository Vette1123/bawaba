import { Camera, Gamepad2, Laptop, MonitorSmartphone, Printer, Smartphone, Speaker, Tablet, Tv, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { cn } from 'cn'
import { Facts, SignalBars, useAct } from './bits.tsx'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { call, post, refresh, useGet, type DeviceView, type Schedule, type Usage } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

const KIND: [RegExp, LucideIcon][] = [
  [/iphone|phone|android|galaxy|redmi|oppo|vivo|realme|infinix|huawei-p|sm-[a-z]\d/i, Smartphone], [/ipad|tab(let)?\b/i, Tablet], [/mac|book|laptop|thinkpad|desktop|pc\b|windows/i, Laptop],
  [/tv|bravia|chromecast|roku|shield/i, Tv], [/ps[345]|playstation|xbox|nintendo|switch/i, Gamepad2], [/cam|ring|hikvision|ezviz|dahua/i, Camera], [/print|epson|canon|hp[0-9a-f]{4}/i, Printer], [/echo|sonos|homepod|speaker/i, Speaker],
]
const iconFor = (d: DeviceView) => KIND.find(([r]) => r.test(`${d.name} ${d.hostname}`))?.[1] ?? MonitorSmartphone
export const useNameOf = () => { const { t } = useI18n(); return (d: Pick<DeviceView, 'name'>) => d.name || t('dev.unnamed') }

export function DeviceName({ device: d, onOpen }: { device: DeviceView; onOpen?: () => void }) {
  const { t } = useI18n()
  const name = useNameOf()(d)
  const Icon = iconFor(d)
  const body = (
    <>
      {/* A new device stays lit until the owner says they know it. */}
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-md', d.isNew ? 'bg-brass text-card' : d.online ? 'bg-secondary' : 'bg-secondary/50 text-muted-foreground')}><Icon className="size-4.5" strokeWidth={1.75} /></span>
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn('min-w-0 truncate font-medium', onOpen && 'group-hover:underline')} title={name}>{name}</span>
          {d.isSelf && <Badge variant="outline" className="shrink-0">{t('dev.self')}</Badge>}
          {d.isNew && <Badge className="shrink-0">{t('dev.new')}</Badge>}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <span className="ltr">{d.ip || d.mac}</span>
          <span>{t(`dev.band.${d.band}`)}</span>
        </span>
      </span>
    </>
  )
  const row = 'flex min-w-0 max-w-full items-center gap-3 text-start'
  return onOpen ? <button type="button" className={cn(row, 'group min-h-11 rounded-md')} onClick={onOpen}>{body}</button> : <div className={row}>{body}</div>
}

const PRESETS = [15, 30, 60, 120, 240]

/** On/off plus timed pause: the two things people do to a device. */
export function InternetControl({ device: d, canBlock, onCustom }: { device: DeviceView; canBlock: boolean; onCustom?: () => void }) {
  const { t, duration, unit } = useI18n()
  const name = useNameOf()(d)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (!d.pausedUntil) return; const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id) }, [d.pausedUntil])
  const block = useAct((on: boolean) => post('/device/block', { mac: d.mac, on }), (on) => t(on ? 'dev.done.block' : 'dev.done.unblock', { name }))
  const pause = useAct((minutes: number) => post('/device/pause', { mac: d.mac, minutes }), (m) => t('dev.done.pause', { name, time: duration(m * 60) }))
  if (d.isSelf || !canBlock) return null
  const off = d.blocked || d.blockedBy.length > 0
  const busy = block.isPending || pause.isPending
  const left = d.pausedUntil ? Math.max(0, (d.pausedUntil - now) / 1000) : 0
  const label = left ? <span className="flex flex-col sm:flex-row sm:gap-1.5"><span>{t('dev.paused')}</span><span>{t('dev.left', { time: left < 90 ? unit(Math.ceil(left), 'second') : duration(left) })}</span></span> : d.blockedBy.includes('schedule') ? t('dev.scheduled') : off ? t('dev.blocked') : t('dev.allowed')
  return (
    <div className="flex min-w-0 items-center justify-end gap-1 sm:gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" disabled={busy} className={cn('h-auto min-h-7 py-1 text-end leading-tight', off ? 'text-warn' : 'text-muted-foreground')}>{label}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {off && <><DropdownMenuItem onSelect={() => block.mutate(false)}>{t('dev.resume')}</DropdownMenuItem><DropdownMenuSeparator /></>}
          {PRESETS.map((m) => <DropdownMenuItem key={m} onSelect={() => pause.mutate(m)}>{t('dev.pause')}: {duration(m * 60)}</DropdownMenuItem>)}
          {onCustom && <DropdownMenuItem onSelect={onCustom}>{t('dev.pause.custom')}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      <Switch checked={!off} disabled={busy} aria-label={`${t('dev.col.internet')}: ${name}`} onCheckedChange={(on) => block.mutate(!on)} />
    </div>
  )
}

const toMin = (v: string) => { const [h, m] = v.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0) }

function Schedules({ mac }: { mac: string }) {
  const { t, clock, date } = useI18n()
  const { data } = useGet<Schedule[]>('/schedules')
  const [days, setDays] = useState(['0', '1', '2', '3', '4', '5', '6'])
  const [from, setFrom] = useState('22:00')
  const [to, setTo] = useState('07:00')
  const act = useAct(async ([path, body]: [string, unknown]) => { await post(path, body); await refresh('/schedules') })
  const day = (d: number, weekday: 'short' | 'long' = 'short') => date(new Date(2026, 1, 1 + d).getTime(), { weekday }) // 1 Feb 2026 is a Sunday
  return (
    <section>
      <h3>{t('dev.schedule')}</h3>
      <p className="mt-0.5 text-sm text-muted-foreground">{t('dev.schedule.hint')}</p>
      <ul className="mt-2 divide-y">
        {data?.filter((s) => s.mac === mac).map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-2.5">
            <Switch checked={!!s.enabled} aria-label={t('dev.schedule')} onCheckedChange={(on) => act.mutate(['/schedule/toggle', { id: s.id, on }])} />
            <span className="min-w-0 flex-1"><span className="block font-medium">{clock(s.start)} – {clock(s.stop)}</span><span className="text-sm text-muted-foreground">{s.days.length === 7 ? '' : [...s.days].map((x) => day(Number(x))).join(', ')}</span></span>
            <Button variant="ghost" size="sm" onClick={() => act.mutate(['/schedule/delete', { id: s.id }])}>{t('remove')}</Button>
          </li>
        ))}
      </ul>
      <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate(['/schedule', { mac, days: days.join(''), start: toMin(from), stop: toMin(to) }]) }}>
        <ToggleGroup type="multiple" variant="outline" size="sm" className="flex-wrap" value={days} onValueChange={(v) => v.length && setDays(v.sort())}>
          {[6, 0, 1, 2, 3, 4, 5].map((d) => <ToggleGroupItem key={d} value={String(d)} aria-label={day(d, 'long')}>{day(d)}</ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex flex-wrap items-end gap-3">
          <Field className="w-auto"><FieldLabel htmlFor="sf">{t('dev.schedule.from')}</FieldLabel><Input id="sf" type="time" required value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field className="w-auto"><FieldLabel htmlFor="st">{t('dev.schedule.to')}</FieldLabel><Input id="st" type="time" required value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Button type="submit" variant="secondary" disabled={act.isPending || from === to}>{t('add')}</Button>
        </div>
      </form>
    </section>
  )
}

function Activity({ mac }: { mac: string }) {
  const { t, date, unit, bytes } = useI18n()
  const { data } = useGet<Usage>(`/usage?days=7&mac=${encodeURIComponent(mac)}`)
  if (!data) return null
  const days = Array.from({ length: 7 }, (_, i) => {
    const from = new Date(data.from); from.setDate(from.getDate() + i)
    const to = new Date(from); to.setDate(to.getDate() + 1)
    const rows = data.rows.filter((r) => r.hour * 3_600_000 >= from.getTime() && r.hour * 3_600_000 < to.getTime())
    return { at: from.getTime(), hours: rows.reduce((n, r) => n + r.online_sec, 0) / 3600, b: rows.reduce((n, r) => n + r.rx + r.tx, 0) }
  })
  return (
    <section>
      <h3>{t('dev.activity')}</h3>
      <ul className="mt-3 flex flex-col gap-1.5">
        {days.map((d) => (
          <li key={d.at} className="grid grid-cols-[3.5rem_1fr_auto] items-center gap-3 text-sm">
            <span className="text-muted-foreground">{date(d.at, { weekday: 'short' })}</span>
            <span className="h-2.5 bg-secondary"><span className="block h-full bg-brass" style={{ width: `${Math.min(100, (d.hours / 24) * 100)}%` }} /></span>
            <span className="min-w-16 text-end">{unit(d.hours, 'hour', d.hours < 10 ? 1 : 0)}{d.b > 0 && ` · ${bytes(d.b)}`}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function DeviceSheet({ device: d, capabilities, onClose }: { device: DeviceView | null; capabilities: string[]; onClose: () => void }) {
  const { dir } = useI18n()
  return (
    <Sheet open={!!d} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side={dir === 'rtl' ? 'left' : 'right'} className="w-full overflow-y-auto sm:max-w-md" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}>{d && <Detail key={d.mac} device={d} capabilities={capabilities} />}</SheetContent>
    </Sheet>
  )
}

function Detail({ device: d, capabilities }: { device: DeviceView; capabilities: string[] }) {
  const { t, ago, duration, date, mbps, mbpsUnit } = useI18n()
  const shown = useNameOf()(d)
  const [name, setName] = useState(d.name)
  const [hours, setHours] = useState('1')
  const [minutes, setMinutes] = useState('0')
  const [limit, setLimit] = useState(d.limitDownMbps ? String(d.limitDownMbps) : '')
  const rename = useAct(() => post('/device/rename', { mac: d.mac, name }), t('saved'))
  const pause = useAct((m: number) => post('/device/pause', { mac: d.mac, minutes: m }), (m) => t('dev.done.pause', { name: shown, time: duration(m * 60) }))
  const setLimitAct = useAct(() => call('setLimit', { mac: d.mac, downMbps: Number(limit) || undefined }), t('saved'))
  const wake = useAct(() => post('/device/wake', { mac: d.mac }), t('dev.wake.done'))
  const canBlock = capabilities.includes('setBlocked') && !d.isSelf
  const total = Number(hours || 0) * 60 + Number(minutes || 0)
  const submit = (f: () => void) => (e: FormEvent) => { e.preventDefault(); f() }

  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle className="pe-8 break-words">{shown}</SheetTitle>
        <SheetDescription>{d.online ? t('dev.filter.online') : t('dev.offline', { time: ago(d.lastSeen || d.firstSeen) })}</SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-7 px-4 pt-2 pb-8">
        <form onSubmit={submit(() => rename.mutate())}>
          <Field>
            <FieldLabel htmlFor="dn">{t('dev.name')}</FieldLabel>
            <InputGroup>
              <InputGroupInput id="dn" maxLength={40} placeholder={d.hostname} value={name} onChange={(e) => setName(e.target.value)} />
              <InputGroupAddon align="inline-end"><InputGroupButton type="submit" disabled={rename.isPending || name === d.name}>{t('save')}</InputGroupButton></InputGroupAddon>
            </InputGroup>
          </Field>
        </form>

        {canBlock && (
          <section>
            <div className="flex items-center justify-between gap-3"><h3>{t('dev.col.internet')}</h3><InternetControl device={d} canBlock /></div>
            <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={submit(() => pause.mutate(total))}>
              <Field className="w-20"><FieldLabel htmlFor="ph">{t('dev.pause.hours')}</FieldLabel><Input id="ph" type="number" min={0} max={24} value={hours} onChange={(e) => setHours(e.target.value)} /></Field>
              <Field className="w-20"><FieldLabel htmlFor="pm">{t('dev.pause.minutes')}</FieldLabel><Input id="pm" type="number" min={0} max={59} value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
              <Button type="submit" variant="secondary" disabled={pause.isPending || total < 1 || total > 1440}>{t('dev.pause')}</Button>
            </form>
          </section>
        )}

        {capabilities.includes('setLimit') && !d.isSelf && (
          <form onSubmit={submit(() => setLimitAct.mutate())}>
            <Field>
              <FieldLabel htmlFor="lim">{t('dev.limit')}</FieldLabel>
              <InputGroup>
                <InputGroupInput id="lim" type="number" inputMode="decimal" min={0.1} max={1000} step="any" value={limit} onChange={(e) => setLimit(e.target.value)} />
                <InputGroupAddon align="inline-end">{mbpsUnit}<InputGroupButton type="submit" disabled={setLimitAct.isPending}>{t('save')}</InputGroupButton></InputGroupAddon>
              </InputGroup>
              <FieldDescription>{t('dev.limit.hint')}</FieldDescription>
            </Field>
          </form>
        )}

        <Facts className="border-y" rows={[
          ['IP', <span className="ltr">{d.ip}</span>],
          ['MAC', <span className="ltr">{d.mac}</span>],
          [t('dev.col.link'), t(`dev.band.${d.band}`)],
          [t('dev.col.signal'), d.rssiDbm !== undefined && d.online ? <SignalBars rssi={d.rssiDbm} /> : null],
          [t('dev.rate'), d.linkMbps ? mbps(d.linkMbps * 1e6) : null],
          [t('dev.col.time'), d.online && d.connectedSec ? duration(d.connectedSec) : null],
          [t('dev.first'), date(d.firstSeen, { dateStyle: 'medium' })],
        ]} />
        {d.randomMac && <p className="text-sm text-muted-foreground">{t('dev.random.hint')}</p>}
        {d.band === 'lan' && !d.online && <Button variant="outline" disabled={wake.isPending} onClick={() => wake.mutate()}>{t('dev.wake')}</Button>}
        {canBlock && <Schedules mac={d.mac} />}
        <Activity mac={d.mac} />
      </div>
    </>
  )
}

export function RandomMac() {
  const { t } = useI18n()
  return <Tooltip><TooltipTrigger className="rounded-sm"><Badge variant="secondary">{t('dev.random')}</Badge></TooltipTrigger><TooltipContent className="max-w-64">{t('dev.random.hint')}</TooltipContent></Tooltip>
}
