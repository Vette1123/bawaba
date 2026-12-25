import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { Confirm, Failure, Loading, Section, useAct } from '@/components/bits'
import { HoursFields, toMin, toTime, type Hours } from '@/components/hours'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { call, refresh, useCall, type Ddns, type DeviceView, type Dmz, type OffHours } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

type Who = Pick<DeviceView, 'mac' | 'ip' | 'name'>

/** One change to the router, then a fresh read of the setting it touched. */
export const useChange = (reads: string) => {
  const { t } = useI18n()
  return useAct(async ([method, args]: [string, Record<string, unknown>]) => { await call(method, args); await refresh(`call:${reads}`) }, t('saved'))
}

function DeviceInput({ id, devices, value, onChange, disabled }: { id: string; devices: Who[]; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <>
      <Input id={id} dir="ltr" required disabled={disabled} list={`${id}-list`} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value.trim())} />
      <datalist id={`${id}-list`}>{devices.filter((d) => d.ip).map((d) => <option key={d.mac} value={d.ip}>{d.name}</option>)}</datalist>
    </>
  )
}

/** Kept by the router itself, so it works while Bawaba is closed. */
export function WifiHours() {
  const { t } = useI18n()
  const { data, error, refetch } = useCall<OffHours>('wifiHours')
  const act = useChange('wifiHours')
  const [edit, setEdit] = useState<Hours | null>(null)
  const v = edit ?? (data && data.start !== data.stop ? { from: toTime(data.start), to: toTime(data.stop), days: data.days } : { from: '01:00', to: '06:00', days: '0123456' })
  // Turning it off keeps the hours the router has, whatever is half typed here.
  const save = (enabled: boolean) => act.mutate(['setWifiHours', enabled || !data ? { enabled, start: toMin(v.from), stop: toMin(v.to), days: v.days } : { ...data, enabled }], { onSuccess: () => setEdit(null) })
  return (
    <Section title={t('wifi.hours')} hint={t('wifi.hours.hint')}>
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : (
        <form className="flex flex-col gap-4 border-y py-4" onSubmit={(e) => { e.preventDefault(); save(true) }}>
          <Field orientation="horizontal">
            <FieldContent><FieldLabel htmlFor="wh">{t('wifi.hours.on')}</FieldLabel></FieldContent>
            <Switch id="wh" checked={data.enabled} disabled={act.isPending || (!data.enabled && v.from === v.to)} onCheckedChange={save} />
          </Field>
          <HoursFields id="wh" value={v} onChange={setEdit}>
            {data.enabled && edit && <Button type="submit" variant="secondary" disabled={act.isPending || v.from === v.to}>{t('save')}</Button>}
          </HoursFields>
        </form>
      )}
    </Section>
  )
}

export function DmzHost({ devices }: { devices: Who[] }) {
  const { t } = useI18n()
  const { data, error, refetch } = useCall<Dmz>('dmz')
  const act = useChange('dmz')
  const [edit, setEdit] = useState<string | null>(null)
  const ip = edit ?? data?.ip ?? ''
  const done = { onSuccess: () => setEdit(null) }
  return (
    <Section title={t('rt.dmz')} hint={t('rt.dmz.hint')}>
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : (
        <div className="flex flex-wrap items-end gap-3">
          {data.enabled && <p className="flex w-full items-center gap-2 text-sm text-warn"><TriangleAlert className="size-4 shrink-0" aria-hidden />{t('rt.dmz.now', { ip: data.ip })}</p>}
          <Field className="min-w-48 flex-1"><FieldLabel htmlFor="dz">{t('rt.ports.device')}</FieldLabel><DeviceInput id="dz" devices={devices} disabled={data.enabled} value={ip} onChange={setEdit} /></Field>
          {data.enabled
            ? <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate(['setDmz', { enabled: false, ip: data.ip }], done)}>{t('rt.dmz.off')}</Button>
            : <Confirm title={t('rt.dmz.title', { ip })} body={t('rt.dmz.body')} action={t('rt.dmz.on')} onConfirm={() => act.mutate(['setDmz', { enabled: true, ip }], done)}><Button variant="outline" disabled={act.isPending || !ip}>{t('rt.dmz.on')}</Button></Confirm>}
        </div>
      )}
    </Section>
  )
}

export function DynamicName() {
  const { t } = useI18n()
  const { data, error, refetch } = useCall<Ddns>('ddns')
  const act = useChange('ddns')
  const [edit, setEdit] = useState<Partial<Ddns> & { password?: string }>({})
  const v = { enabled: false, provider: '', host: '', username: '', ...data, ...edit }
  const field = (k: 'provider' | 'host' | 'username', label: string, placeholder?: string) => (
    <Field><FieldLabel htmlFor={`dd-${k}`}>{label}</FieldLabel><Input id={`dd-${k}`} dir="ltr" required autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={placeholder} value={v[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></Field>
  )
  return (
    <Section title={t('rt.ddns')} hint={t('rt.ddns.hint')}>
      {error ? <Failure error={error} retry={() => void refetch()} /> : !data ? <Loading /> : (
        <form onSubmit={(e) => { e.preventDefault(); act.mutate(['setDdns', v], { onSuccess: () => setEdit({}) }) }}>
          <FieldGroup className="gap-4">
            <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="dd-on">{t('rt.ddns.on')}</FieldLabel></FieldContent><Switch id="dd-on" checked={v.enabled} onCheckedChange={(enabled) => setEdit({ ...edit, enabled })} /></Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {data.providers
                ? <Field><FieldLabel htmlFor="dd-provider">{t('rt.ddns.provider')}</FieldLabel><Select required value={v.provider} onValueChange={(provider) => setEdit({ ...edit, provider })}><SelectTrigger id="dd-provider" className="w-full"><SelectValue placeholder={t('rt.ddns.pick')} /></SelectTrigger><SelectContent>{data.providers.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select></Field>
                : field('provider', t('rt.ddns.provider'))}
              {field('host', t('rt.ddns.host'), 'myhome.example.org')}{field('username', t('connect.username'))}
              <Field><FieldLabel htmlFor="dd-pw">{t('rt.ddns.password')}</FieldLabel><Input id="dd-pw" type="password" dir="ltr" autoComplete="off" value={edit.password ?? ''} onChange={(e) => setEdit({ ...edit, password: e.target.value })} /><FieldDescription>{t('rt.ddns.password.hint')}</FieldDescription></Field>
            </div>
            <Button type="submit" variant="secondary" className="self-start" disabled={act.isPending || !Object.keys(edit).length}>{t('save')}</Button>
          </FieldGroup>
        </form>
      )}
    </Section>
  )
}
