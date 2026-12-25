import { Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Confirm, Loading, Page, SignalBars, useAct } from '@/components/bits'
import { DeviceName, DeviceSheet, InternetControl, RandomMac, useNameOf } from '@/components/device'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { post, type DeviceView } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

const isOff = (d: DeviceView) => d.blocked || d.blockedBy.length > 0
const FILTERS = { online: (d: DeviceView) => d.online, blocked: isOff, all: () => true }
const SORTS = {
  name: (a: DeviceView, b: DeviceView) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name),
  signal: (a: DeviceView, b: DeviceView) => (b.rssiDbm ?? -999) - (a.rssiDbm ?? -999),
  recent: (a: DeviceView, b: DeviceView) => (a.connectedSec ?? 1e9) - (b.connectedSec ?? 1e9) || b.lastSeen - a.lastSeen,
}

export function Devices({ snapshot }: ViewProps) {
  const { t, num, duration, ago } = useI18n()
  const nameOf = useNameOf()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<keyof typeof FILTERS>('online')
  const [sort, setSort] = useState<keyof typeof SORTS>('name')
  const [open, setOpen] = useState<string | null>(null)
  const seen = useAct(() => post('/device/seen'))
  const everyone = useAct((on: boolean) => post('/device/everyone', { on }), (on) => t(on ? 'e.everyone_cut' : 'e.everyone_restored'))
  const all = snapshot?.devices ?? []
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return all.filter(FILTERS[filter]).filter((d) => !s || `${d.name} ${d.hostname} ${d.ip} ${d.mac}`.toLowerCase().includes(s)).sort(SORTS[sort])
  }, [all, q, filter, sort])
  if (!snapshot) return <Loading rows={8} />

  const caps = snapshot.capabilities
  const canBlock = caps.includes('setBlocked')
  const fresh = all.filter((d) => d.isNew && d.online)
  const cut = all.some((d) => d.blockedBy.includes('everyone'))
  const others = all.filter((d) => d.online && !d.isSelf && !isOff(d)).length

  return (
    <Page
      title={t('nav.devices')}
      actions={canBlock && !cut && (
        <Confirm destructive title={t('dev.everyone.title')} body={t('dev.everyone.body', { n: others })} action={t('dev.everyone')} onConfirm={() => everyone.mutate(true)}>
          <Button variant="outline" disabled={everyone.isPending || !others}>{t('dev.everyone')}</Button>
        </Confirm>
      )}
    >
      {cut && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn/50 bg-warn/10 px-4 py-3">
          <p>{t('dev.everyone.on')}</p>
          <Button disabled={everyone.isPending} onClick={() => everyone.mutate(false)}>{t('dev.everyone.restore')}</Button>
        </div>
      )}
      {fresh.length > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brass/50 bg-brass-soft px-4 py-3">
          <p className="min-w-0 break-words">{t('dev.new.banner', { n: fresh.length, names: fresh.slice(0, 3).map(nameOf).join(', ') })}</p>
          <Button variant="outline" size="sm" disabled={seen.isPending} onClick={() => seen.mutate()}>{t('dev.new.ok')}</Button>
        </div>
      )}

      <div>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <InputGroup className="w-full sm:w-72">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput type="search" aria-label={t('dev.search')} placeholder={t('dev.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </InputGroup>
          <ToggleGroup type="single" variant="outline" value={filter} onValueChange={(v) => v && setFilter(v as typeof filter)}>
            {(Object.keys(FILTERS) as (typeof filter)[]).map((f) => <ToggleGroupItem key={f} value={f}>{t(`dev.filter.${f}`)} <span className="text-muted-foreground">{num(all.filter(FILTERS[f]).length)}</span></ToggleGroupItem>)}
          </ToggleGroup>
          <Select value={sort} onValueChange={(v) => setSort(v as typeof sort)}>
            <SelectTrigger aria-label={t('dev.sort')} className="sm:ms-auto"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(SORTS) as (typeof sort)[]).map((s) => <SelectItem key={s} value={s}>{t(`dev.sort.${s}`)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {shown.length === 0
          ? <p className="border-y py-10 text-center text-muted-foreground">{t(filter === 'blocked' && !q ? 'dev.empty.blocked' : 'dev.empty')}</p>
          : (
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('dev.col.device')}</TableHead>
                  <TableHead className="hidden w-40 md:table-cell">{t('dev.col.signal')}</TableHead>
                  <TableHead className="hidden w-56 lg:table-cell">{t('dev.col.time')}</TableHead>
                  {canBlock && <TableHead className="w-36 text-end sm:w-52">{t('dev.col.internet')}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((d) => (
                  <TableRow key={d.mac}>
                    <TableCell className="py-3"><DeviceName device={d} onOpen={() => setOpen(d.mac)} /></TableCell>
                    <TableCell className="hidden md:table-cell">{d.online && d.rssiDbm !== undefined ? <SignalBars rssi={d.rssiDbm} /> : <span className="text-muted-foreground">–</span>}</TableCell>
                    <TableCell className="hidden lg:table-cell">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className={d.online ? '' : 'text-muted-foreground'}>{d.online ? (d.connectedSec ? duration(d.connectedSec) : '–') : ago(d.lastSeen || d.firstSeen)}</span>
                        {d.randomMac && <RandomMac />}
                      </span>
                    </TableCell>
                    {canBlock && <TableCell><InternetControl device={d} canBlock onCustom={() => setOpen(d.mac)} /></TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </div>
      <DeviceSheet device={all.find((d) => d.mac === open) ?? null} capabilities={caps} onClose={() => setOpen(null)} />
    </Page>
  )
}
