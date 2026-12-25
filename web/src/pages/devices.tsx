import { Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Confirm, Loading, Page, SignalBars, useAct } from '@/components/bits'
import { DeviceName, DeviceSheet, InternetControl, isOff, RandomMac, useNameOf } from '@/components/device'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { isMine, post, type DeviceView } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { closeDetail, openDetail, useDetail } from '@/lib/route'

const waits = (d: DeviceView) => d.blockedBy.includes('door')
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
  const [group, setGroup] = useState<string | null>(null)
  const [sort, setSort] = useState<keyof typeof SORTS>('name')
  const open = useDetail()
  const setOpen = (mac: string) => openDetail('devices', mac)
  const seen = useAct((mac?: string) => post('/device/seen', { mac }))
  const door = useAct((on: boolean) => post('/door', { mode: on ? 'ask' : 'open' }))
  const deny = useAct(async (mac: string) => { await post('/device/block', { mac, on: true }); await post('/device/seen', { mac }) })
  const endFirst = useAct(() => post('/device/priority', {}))
  const everyone = useAct((on: boolean) => post('/device/everyone', { on }), (on) => t(on ? 'e.everyone_cut' : 'e.everyone_restored'))
  const all = snapshot?.devices ?? []
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return all.filter(FILTERS[filter]).filter((d) => !group || d.group === group).filter((d) => !s || `${d.name} ${d.group ?? ''} ${d.hostname} ${d.ip} ${d.mac}`.toLowerCase().includes(s)).sort(SORTS[sort])
  }, [all, q, filter, group, sort])
  if (!snapshot) return <Loading rows={8} />

  const caps = snapshot.capabilities
  const canBlock = caps.includes('setBlocked')
  const waiting = all.filter(waits)
  const fresh = all.filter((d) => d.isNew && d.online && !waits(d))
  const groups = [...new Set(all.flatMap((d) => (d.group ? [d.group] : [])))].sort()
  const first = snapshot.priority && all.find((d) => d.mac === snapshot.priority!.mac)
  const cut = all.some((d) => d.blockedBy.includes('everyone'))
  const others = all.filter((d) => d.online && !isMine(d) && !isOff(d)).length

  // A router that reports neither gets no empty columns.
  const knows = { signal: all.some((d) => d.rssiDbm !== undefined), time: shown.some((d) => d.connectedSec !== undefined || !d.online) }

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
      {first && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brass/50 bg-brass-soft px-4 py-3">
          <p className="min-w-0 break-words">{t('dev.first.banner', { name: nameOf(first), time: duration(Math.max(60, (snapshot.priority!.until - Date.now()) / 1000)), n: snapshot.priority!.mbps })}</p>
          <Button variant="outline" size="sm" disabled={endFirst.isPending} onClick={() => endFirst.mutate()}>{t('dev.first.stop')}</Button>
        </div>
      )}
      {waiting.length > 0 && (
        <section aria-labelledby="door-title" className="rounded-lg border border-brass/50 bg-brass-soft px-4">
          <h2 id="door-title" className="pt-3">{t('dev.waiting.title')}</h2>
          <ul className="divide-y divide-brass/30">
            {waiting.map((d) => (
              <li key={d.mac} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <DeviceName device={d} onOpen={() => setOpen(d.mac)} />
                <span className="flex gap-2">
                  <Button size="sm" disabled={seen.isPending} onClick={() => seen.mutate(d.mac)}>{t('dev.letin')}</Button>
                  <Button size="sm" variant="outline" disabled={deny.isPending} onClick={() => deny.mutate(d.mac)}>{t('dev.deny')}</Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {fresh.length > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brass/50 bg-brass-soft px-4 py-3">
          <p className="min-w-0 break-words">{t('dev.new.banner', { n: fresh.length, names: fresh.slice(0, 3).map((d) => d.name || d.ip || nameOf(d)).join(', ') })}</p>
          <Button variant="outline" size="sm" disabled={seen.isPending} onClick={() => seen.mutate(undefined)}>{t('dev.new.ok')}</Button>
        </div>
      )}

      {groups.length > 0 && canBlock && (
        <section>
          <h2 id="groups-title" className="mb-2">{t('dev.groups')}</h2>
          <ul className="divide-y border-y" aria-labelledby="groups-title">
            {groups.map((g) => {
              const inside = all.filter((d) => d.group === g)
              return (
                <li key={g} className="flex items-center justify-between gap-3 py-2.5">
                  <button type="button" className="group min-h-11 min-w-0 flex-1 rounded-md text-start" onClick={() => { setGroup(g); setQ(''); setFilter('all') }}><span className="block truncate font-medium group-hover:underline">{g}</span><span className="text-sm text-muted-foreground">{t('dev.group.n', { n: inside.length })}</span></button>
                  <InternetControl devices={inside} name={g} canBlock />
                </li>
              )
            })}
          </ul>
        </section>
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
          {group && <Button variant="secondary" onClick={() => setGroup(null)}><span className="max-w-40 truncate">{group}</span><X /><span className="sr-only">{t('dev.group.clear')}</span></Button>}
          <Select value={sort} onValueChange={(v) => setSort(v as typeof sort)}>
            <SelectTrigger aria-label={t('dev.sort')} className="sm:ms-auto"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(SORTS) as (typeof sort)[]).filter((s) => s !== 'signal' || knows.signal).map((s) => <SelectItem key={s} value={s}>{t(`dev.sort.${s}`)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {shown.length === 0
          ? <p className="border-y py-10 text-center text-muted-foreground">{t(filter === 'blocked' && !q ? 'dev.empty.blocked' : 'dev.empty')}</p>
          : (
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('dev.col.device')}</TableHead>
                  {knows.signal && <TableHead className="hidden w-40 md:table-cell">{t('dev.col.signal')}</TableHead>}
                  {knows.time && <TableHead className="hidden w-56 lg:table-cell">{t('dev.col.time')}</TableHead>}
                  {canBlock && <TableHead className="w-36 text-end min-[360px]:w-40 sm:w-60">{t('dev.col.internet')}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((d) => (
                  <TableRow key={d.mac}>
                    <TableCell className="py-3 whitespace-normal"><DeviceName device={d} onOpen={() => setOpen(d.mac)} /></TableCell>
                    {knows.signal && <TableCell className="hidden md:table-cell">{d.online && d.rssiDbm !== undefined ? <SignalBars rssi={d.rssiDbm} /> : <span className="text-muted-foreground">–</span>}</TableCell>}
                    {knows.time && <TableCell className="hidden lg:table-cell">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className={d.online ? '' : 'text-muted-foreground'}>{d.online ? (d.connectedSec ? duration(d.connectedSec) : '–') : ago(d.lastSeen || d.firstSeen)}</span>
                        {d.randomMac && <RandomMac />}
                      </span>
                    </TableCell>}
                    {canBlock && <TableCell><InternetControl devices={[d]} name={nameOf(d)} canBlock onCustom={() => setOpen(d.mac)} /></TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </div>
      {canBlock && (
        <Field orientation="horizontal" className="border-y py-3">
          <FieldContent><FieldLabel htmlFor="door">{t('dev.door')}</FieldLabel><FieldDescription>{t('dev.door.hint')}</FieldDescription></FieldContent>
          <Switch id="door" checked={snapshot.door === 'ask'} disabled={door.isPending} onCheckedChange={(on) => door.mutate(on)} />
        </Field>
      )}
      <DeviceSheet device={all.find((d) => d.mac === open) ?? null} snapshot={snapshot} onClose={() => closeDetail('devices')} />
    </Page>
  )
}
