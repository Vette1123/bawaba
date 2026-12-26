import type { ReactNode } from 'react'
import { Section, useAct } from './bits.tsx'
import { useWatching } from './routers.tsx'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { APK, post, refresh, useLive, type AppState } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

const Row = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => (
  <Field orientation="horizontal" className="py-3"><FieldContent><FieldTitle>{title}</FieldTitle><FieldDescription>{hint}</FieldDescription></FieldContent>{children}</Field>
)

/** Settings, in the Android app only: what keeps Bawaba working while it is closed. */
export function ThisPhone({ settings }: { settings: AppState['settings'] }) {
  const { t } = useI18n()
  const phone = useLive('phone'), fresh = useLive('fresh'), watching = useWatching()
  const watch = useAct(async (on: boolean) => { await post('/settings', { watch: on }); await refresh('/state') })
  const alerts = useAct(async () => (await import('@/lib/phone')).allow('alerts'))
  const battery = useAct(async () => (await import('@/lib/phone')).settings('app'))
  if (!phone) return null
  return (
    <Section title={t('here.title')} className="lg:col-span-2">
      <div className="divide-y border-y">
        {fresh && <Row title={t('here.new')} hint={t('here.new.hint', { v: fresh })}><Button asChild><a href={APK}>{t('here.new.get')}</a></Button></Row>}
        {!phone.alerts && <Row title={t('here.alerts')} hint={t('here.alerts.hint')}><Button variant="secondary" disabled={alerts.isPending} onClick={() => alerts.mutate()}>{t('app.allow')}</Button></Row>}
        {!phone.battery && <Row title={t('here.battery')} hint={t('here.battery.hint')}><Button variant="secondary" onClick={() => battery.mutate()}>{t('here.battery.go')}</Button></Row>}
        <Field orientation="horizontal" className="py-3">
          <FieldContent><FieldLabel htmlFor="wt">{t('here.watch')}</FieldLabel><FieldDescription>{t(watching ? 'here.watch.outages' : 'here.watch.hint')}</FieldDescription></FieldContent>
          <Switch id="wt" checked={settings.watch} disabled={watch.isPending} onCheckedChange={(on) => watch.mutate(on)} />
        </Field>
      </div>
      <p className="text-sm text-muted-foreground">{t('here.version', { v: phone.version })}</p>
    </Section>
  )
}
