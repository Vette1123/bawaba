import { ArrowRight, ChevronDown, ExternalLink } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Confirm, Facts, Failure, Loading, Page, Section, useAct } from '@/components/bits'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { APP, call, DEMO, refresh, useCall, type LanSettings, type PortForward, type Toggle } from '@/lib/api'
import type { Key } from '@/lib/dict'
import { useI18n } from '@/lib/i18n'
import { AWAY } from '@/lib/pwa'
import { go } from '@/lib/route'
import { DmzHost, DynamicName, useChange } from './router-more.tsx'

type Caps = { has: (c: string) => boolean }

function Lan() {
  const { t } = useI18n()
  const lan = useCall<LanSettings>('lan')
  const act = useChange('lan')
  const [edit, setEdit] = useState<Partial<LanSettings>>({})
  if (lan.error) return <Section title={t('rt.lan')}><Failure error={lan.error} retry={() => void lan.refetch()} /></Section>
  const l = lan.data && { ...lan.data, ...edit }
  const field = (k: 'rangeStart' | 'rangeEnd', label: string) => (
    <Field><FieldLabel htmlFor={k}>{label}</FieldLabel><Input id={k} dir="ltr" disabled={!l?.dhcpEnabled} value={l?.[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value.trim() })} /></Field>
  )
  return (
    <Section title={t('rt.lan')}>
      {!l ? <Loading /> : (
        <form onSubmit={(e) => { e.preventDefault(); act.mutate(['setLan', edit], { onSuccess: () => setEdit({}) }) }}>
          <FieldGroup className="gap-4">
            <Field orientation="horizontal" className="justify-between"><FieldLabel htmlFor="dhcp">{t('rt.dhcp')}</FieldLabel><Switch id="dhcp" checked={l.dhcpEnabled} onCheckedChange={(v) => setEdit({ ...edit, dhcpEnabled: v })} /></Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{field('rangeStart', t('rt.range.start'))}{field('rangeEnd', t('rt.range.end'))}</div>
            <Button type="submit" className="self-start" disabled={act.isPending || !Object.keys(edit).length}>{t('save')}</Button>
          </FieldGroup>
        </form>
      )}
    </Section>
  )
}

function Switches({ canSet }: { canSet: boolean }) {
  const { t, has } = useI18n()
  const { data, error, refetch } = useCall<Toggle[]>('toggles')
  const act = useChange('toggles')
  if (data && !data.length) return null
  const row = (x: Toggle) => (
      <Field key={x.id} orientation="horizontal" className="items-center! py-3">
        <FieldContent><FieldLabel htmlFor={x.id}>{has(`rt.t.${x.id}`) ? t(`rt.t.${x.id}` as Key) : x.id}</FieldLabel></FieldContent>
        {x.options.join() === '0,1'
          ? <Switch id={x.id} disabled={!canSet || act.isPending} checked={x.value === '1'} onCheckedChange={(v) => act.mutate(['setToggle', { id: x.id, value: v ? '1' : '0' }])} />
          : <Select disabled={!canSet || act.isPending} value={x.value} onValueChange={(value) => act.mutate(['setToggle', { id: x.id, value }])}><SelectTrigger id={x.id}><SelectValue /></SelectTrigger><SelectContent>{x.options.map((o) => <SelectItem key={o} value={o} disabled={o === 'schedule' || o === 'standard'}>{has(`rt.o.${o.toLowerCase()}`) ? t(`rt.o.${o.toLowerCase()}` as Key) : o}</SelectItem>)}</SelectContent></Select>}
      </Field>
  )
  const group = (prefix: string) => data?.filter((x) => x.id.startsWith(prefix)) ?? []
  return (
    <Section title={t('rt.switches')}>
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : (
        <div className="divide-y border-y">
          {data.filter((x) => !/^(alg|dos)_/.test(x.id)).map(row)}
          {(['dos', 'alg'] as const).map((k) => group(`${k}_`).length > 0 && (
            <details key={k} className="group py-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm font-medium [&::-webkit-details-marker]:hidden">{t(`rt.${k}`)}<ChevronDown aria-hidden className="size-4 shrink-0 text-brass transition-transform duration-150 group-open:rotate-180" /></summary>
              <p className="mt-1 max-w-[62ch] text-sm text-muted-foreground">{t(`rt.${k}.hint`)}</p>
              <div className="mt-2 divide-y border-t">{group(`${k}_`).map(row)}</div>
            </details>
          ))}
        </div>
      )}
    </Section>
  )
}

function Sites({ canSet }: { canSet: boolean }) {
  const { t } = useI18n()
  const { data, error, refetch } = useCall<string[]>('blockedSites')
  const act = useChange('blockedSites')
  const [site, setSite] = useState('')
  return (
    <Section title={t('rt.sites')} hint={t('rt.sites.hint')}>
      {canSet && (
        <form onSubmit={(e) => { e.preventDefault(); act.mutate(['setSiteBlocked', { site, blocked: true }], { onSuccess: () => setSite('') }) }}>
          <InputGroup><InputGroupInput dir="ltr" required aria-label={t('tool.site')} placeholder="example.com" autoCapitalize="none" value={site} onChange={(e) => setSite(e.target.value)} /><InputGroupAddon align="inline-end"><InputGroupButton type="submit" disabled={act.isPending}>{t('rt.sites.add')}</InputGroupButton></InputGroupAddon></InputGroup>
        </form>
      )}
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : data.length
        ? <ul className="divide-y border-y">{data.map((s) => <li key={s} className="flex items-center justify-between gap-3 py-2"><span className="ltr min-w-0 break-all">{s}</span>{canSet && <Button variant="ghost" size="sm" disabled={act.isPending} onClick={() => act.mutate(['setSiteBlocked', { site: s, blocked: false }])}>{t('remove')}</Button>}</li>)}</ul>
        : <p className="text-muted-foreground">{t('rt.sites.empty')}</p>}
    </Section>
  )
}

function Ports({ caps, devices }: { caps: Caps; devices: { ip: string; name: string }[] }) {
  const { t } = useI18n()
  const { data, error, refetch } = useCall<PortForward[]>('forwards')
  const act = useChange('forwards')
  const empty = { name: '', port: '', ip: '', protocol: 'TCP/UDP' }
  const [f, setF] = useState(empty)
  const add = (e: FormEvent) => {
    e.preventDefault()
    const p = Number(f.port)
    act.mutate(['addForward', { name: f.name, protocol: f.protocol, externalStart: p, internalIp: f.ip, internalPort: p }], { onSuccess: () => setF(empty) })
  }
  return (
    <Section title={t('rt.ports')} hint={t('rt.ports.hint')}>
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : data.length
        ? <ul className="divide-y border-y">{data.map((p) => <li key={p.id} className="flex items-center justify-between gap-3 py-2.5"><span className="min-w-0"><span className="block break-words font-medium">{p.name}</span><span className="ltr text-sm text-muted-foreground">{p.protocol} {p.externalStart}{p.externalEnd !== p.externalStart && `–${p.externalEnd}`} <ArrowRight className="inline size-3.5" aria-hidden /> {p.internalIp}:{p.internalPort}</span></span>{caps.has('removeForward') && <Button variant="ghost" size="sm" disabled={act.isPending} onClick={() => act.mutate(['removeForward', { id: p.id }])}>{t('remove')}</Button>}</li>)}</ul>
        : <p className="text-muted-foreground">{t('rt.ports.empty')}</p>}
      {caps.has('addForward') && (
        <form onSubmit={add} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field><FieldLabel htmlFor="pn">{t('rt.ports.name')}</FieldLabel><Input id="pn" required maxLength={32} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field><FieldLabel htmlFor="pp">{t('rt.ports.port')}</FieldLabel><Input id="pp" type="number" inputMode="numeric" required min={1} max={65535} value={f.port} onChange={(e) => setF({ ...f, port: e.target.value })} /></Field>
          <Field><FieldLabel htmlFor="pi">{t('rt.ports.device')}</FieldLabel><Input id="pi" dir="ltr" required list="lan-devices" value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value.trim() })} /><datalist id="lan-devices">{devices.map((d) => <option key={d.ip} value={d.ip}>{d.name}</option>)}</datalist></Field>
          <Field><FieldLabel htmlFor="pr">{t('rt.ports.proto')}</FieldLabel><Select value={f.protocol} onValueChange={(protocol) => setF({ ...f, protocol })}><SelectTrigger id="pr" className="w-full"><SelectValue /></SelectTrigger><SelectContent>{['TCP/UDP', 'TCP', 'UDP'].map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent></Select></Field>
          <Button type="submit" variant="secondary" className="justify-self-start" disabled={act.isPending}>{t('rt.ports.add')}</Button>
        </form>
      )}
    </Section>
  )
}

function Power({ caps }: { caps: Caps }) {
  const { t } = useI18n()
  const [pw, setPw] = useState({ oldPassword: '', newPassword: '' })
  const reboot = useAct(() => call('reboot'), t('rt.reboot.done'))
  const reconnect = useAct(() => call('reconnect'), t('e.reconnect'))
  const change = useAct(() => call('changePassword', pw), () => { setPw({ oldPassword: '', newPassword: '' }); return t('saved') })
  return (
    <Section title={t('rt.power')}>
      <div className="divide-y border-y">
        {caps.has('reboot') && (
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p className="max-w-[44ch] text-muted-foreground">{t('rt.reboot.body')}</p>
            <Confirm destructive title={t('rt.reboot.title')} body={t('rt.reboot.body')} action={t('rt.reboot')} onConfirm={() => reboot.mutate()}><Button variant="outline" disabled={reboot.isPending}>{t('rt.reboot')}</Button></Confirm>
          </div>
        )}
        {caps.has('reconnect') && (
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p className="max-w-[44ch] text-muted-foreground">{t('rt.reconnect.hint')}</p>
            <Confirm title={t('rt.reconnect')} body={t('rt.reconnect.hint')} action={t('rt.reconnect')} onConfirm={() => reconnect.mutate()}><Button variant="outline" disabled={reconnect.isPending}>{t('rt.reconnect')}</Button></Confirm>
          </div>
        )}
        {caps.has('changePassword') && (
          <form className="grid grid-cols-1 gap-4 py-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); change.mutate() }}>
            <Field><FieldLabel htmlFor="po">{t('rt.password.old')}</FieldLabel><Input id="po" type="password" dir="ltr" required autoComplete="current-password" value={pw.oldPassword} onChange={(e) => setPw({ ...pw, oldPassword: e.target.value })} /></Field>
            <Field><FieldLabel htmlFor="pnw">{t('rt.password.new')}</FieldLabel><Input id="pnw" type="password" dir="ltr" required minLength={8} autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
            <Button type="submit" variant="secondary" className="justify-self-start" disabled={change.isPending}>{t('rt.password')}</Button>
          </form>
        )}
      </div>
    </Section>
  )
}

export function Router({ state, snapshot: s }: ViewProps) {
  const { t, duration, num } = useI18n()
  const [native, setNative] = useState(false)
  if (!s) return <Loading rows={8} />
  const caps: Caps = { has: (c) => s.capabilities.includes(c) }
  const url = `http://localhost:4456/__open?key=${encodeURIComponent(state.nativeKey)}&to=/`
  const i = s.info
  return (
    <Page title={t('nav.router')}>
      <div className="grid grid-cols-1 gap-x-14 gap-y-12 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-12">
          <Section title={t('rt.info')} hint={!['huawei-ont', 'any'].includes(s.router.family) && <>{t('rt.untried')} <a className="underline" href="https://github.com/Vette1123/bawaba/issues/new?title=Router%20report" target="_blank" rel="noreferrer">{t('rt.untried.tell')}</a></>}>
            <Facts className="border-y" rows={[
              [t('rt.hardware'), <span className="ltr">{[i?.vendor, i?.model || s.router.model, i?.hardware].filter(Boolean).join(' ')}</span>],
              [t('rt.firmware'), i?.firmware && <span className="ltr">{i.firmware}</span>],
              [t('rt.serial'), i?.serial && <span className="ltr">{i.serial}</span>],
              [t('connect.address'), <span className="ltr">{s.router.host}</span>],
              [t('tool.ip'), s.wan?.ip && <span className="ltr">{s.wan.ip}</span>],
              [t('home.uptime'), i?.uptimeSec && duration(i.uptimeSec)],
              [t('rt.temp'), i?.temperatureC !== undefined ? `${num(i.temperatureC)}°C` : null, (i?.temperatureC ?? 0) >= 75 ? 'warn' : undefined],
            ]} />
          </Section>
          {caps.has('lan') && caps.has('setLan') && <Lan />}
          {caps.has('forwards') && <Ports caps={caps} devices={s.devices.filter((d) => d.ip)} />}
        </div>
        <div className="flex min-w-0 flex-col gap-12">
          {(caps.has('reboot') || caps.has('reconnect') || caps.has('changePassword')) && <Power caps={caps} />}
          {caps.has('toggles') && <Switches canSet={caps.has('setToggle')} />}
          {caps.has('dmz') && caps.has('setDmz') && <DmzHost devices={s.devices.filter((d) => d.ip)} />}
          {caps.has('ddns') && caps.has('setDdns') && <DynamicName />}
          {caps.has('blockedSites') && <Sites canSet={caps.has('setSiteBlocked')} />}
        </div>
      </div>
      {s.router.family === 'any' && (
        <Section title={t('rt.watch')} hint={t('rt.watch.hint')}>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => go('connect')}>{t('rt.watch.sign')}</Button>
            <Button variant="outline" asChild><a href={`http://${s.router.host}`} target="_blank" rel="noreferrer"><ExternalLink aria-hidden />{t('routers.page')}</a></Button>
          </div>
        </Section>
      )}
      {caps.has('native') && !DEMO && !AWAY && (
        <Section
          title={t('rt.native')} hint={t('rt.native.hint')}
          actions={APP ? <Button variant="secondary" asChild><a href={`http://${s.router.host}`}><ExternalLink />{t('rt.native.tab')}</a></Button> : <><Button variant="secondary" onClick={() => setNative(!native)}>{t(native ? 'hide' : 'rt.native.open')}</Button><Button variant="ghost" asChild><a href={url} target="_blank" rel="noreferrer"><ExternalLink />{t('rt.native.tab')}</a></Button></>}
        >
          {native && <iframe title={t('rt.native')} src={url} className="h-[44rem] w-full rounded-lg border bg-white" />}
        </Section>
      )}
    </Page>
  )
}
