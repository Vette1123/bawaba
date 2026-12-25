import { Download, Share, Smartphone, SquarePlus } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { renderSVG } from 'uqr'
import { Confirm, CopyButton, Section, useAct } from './bits.tsx'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { DEMO, post, queryClient, refresh, useGet } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { AWAY, install, installed, IOS, setAlerts, usePwa } from '@/lib/pwa'

interface PhoneState { on: boolean; name: string; ip: string | null; tail: string | null; port: number; phones: { id: number; name: string; paired: number; last_seen: number }[] }

const Steps = ({ items }: { items: ReactNode[] }) => (
  <ol className="flex flex-col gap-3">
    {items.map((x, i) => (
      <li key={i} className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-start gap-2.5">
        <span className="grid size-6 place-items-center rounded-sm bg-brass-soft text-sm font-semibold">{i + 1}</span><span className="min-w-0 pt-px">{x}</span>
      </li>
    ))}
  </ol>
)

/** On the Mac: let a phone in. */
export function PairPhones() {
  const { t, ago, unit } = useI18n()
  const { data: p } = useGet<PhoneState>('/phone', { every: 4000 })
  const [code, setCode] = useState<{ code: string; until: number } | null>(null)
  const [now, setNow] = useState(Date.now())
  const turn = useAct(async (on: boolean) => { queryClient.setQueryData(['/phone'], await post<PhoneState>('/phone', { on })); setCode(on ? await post('/phone/code') : null) })
  const fresh = useAct(async () => setCode(await post('/phone/code')))
  const forget = useAct(async (id: number) => { await post('/phone/forget', { id }); await refresh('/phone') })
  useEffect(() => { if (!code) return; const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id) }, [code])
  // The code is spent as soon as a phone uses it.
  const count = p?.phones.length ?? 0
  useEffect(() => setCode(null), [count])
  const left = code ? Math.ceil((code.until - now) / 60_000) : 0
  const live = code && left > 0
  const qr = useMemo(() => (live && p ? renderSVG(`${p.name}/#pair=${code.code}`, { border: 2 }) : ''), [live, code, p?.name])
  if (!p) return null
  return (
    <Section title={t('phone.title')} hint={t('phone.hint')} className="lg:col-span-2">
      <Field orientation="horizontal" className="border-y py-3">
        <FieldContent><FieldLabel htmlFor="ph-on">{t('phone.on')}</FieldLabel><FieldDescription>{t('phone.on.hint')}</FieldDescription></FieldContent>
        <Switch id="ph-on" checked={p.on} disabled={turn.isPending} onCheckedChange={(on) => turn.mutate(on)} />
      </Field>
      {p.on && (
        <div className="grid grid-cols-1 gap-x-14 gap-y-8 lg:grid-cols-2">
          <div className="flex flex-col gap-4">
            {live ? (
              <div className="flex flex-wrap items-center gap-5">
                <div role="img" aria-label={t('phone.qr')} className="size-44 shrink-0 rounded-md border bg-white p-1 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} />
                <div className="min-w-0 flex-1 basis-44">
                  <p className="text-sm text-muted-foreground">{t('phone.code')}</p>
                  <p className="ltr w-fit text-2xl font-semibold tracking-[0.12em]">{code.code.slice(0, 4)} {code.code.slice(4)}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{t('phone.code.left', { time: unit(left, 'minute') })}</p>
                </div>
              </div>
            ) : <Button className="w-fit" disabled={fresh.isPending} onClick={() => fresh.mutate()}><Smartphone />{t('phone.add')}</Button>}
            {live && <Steps items={[t('phone.step.scan'), t('phone.step.warn'), t('phone.step.install')]} />}
            {live && <p className="text-sm break-words text-muted-foreground">{t('phone.fallback')} <span className="ltr">{p.ip ?? p.name}</span></p>}
          </div>
          <div className="flex flex-col gap-6">
            <div>
              <h3>{t('phone.list')}</h3>
              {count === 0 ? <p className="mt-2 text-sm text-muted-foreground">{t('phone.none')}</p> : (
                <ul className="mt-2 divide-y border-y">
                  {p.phones.map((x) => (
                    <li key={x.id} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="min-w-0"><span className="block truncate font-medium">{x.name}</span><span className="text-sm text-muted-foreground">{t('phone.seen', { time: ago(x.last_seen) })}</span></span>
                      <Confirm destructive title={t('phone.forget.title', { name: x.name })} body={t('phone.forget.body')} action={t('phone.forget')} onConfirm={() => forget.mutate(x.id)}><Button variant="ghost" size="sm">{t('phone.forget')}</Button></Confirm>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {p.tail && (
              <div>
                <h3>{t('phone.away')}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{t('phone.away.hint')}</p>
                <div className="mt-2 flex items-start gap-2 rounded-md border bg-card p-3"><pre dir="ltr" className="min-w-0 flex-1 overflow-x-auto font-mono text-xs leading-relaxed">{`/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg ${p.port}`}</pre><CopyButton variant="ghost" text={`/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg ${p.port}`} /></div>
                <p className="mt-2 text-sm break-all"><span className="ltr">{p.tail}</span></p>
              </div>
            )}
          </div>
        </div>
      )}
    </Section>
  )
}

const Certificate = () => {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground">{t('app.cert')}</p>
      <Steps items={[
        <Button key="d" variant="secondary" asChild><a href="/bawaba-ca.crt" download><Download />{t('app.cert.get')}</a></Button>,
        t(IOS ? 'app.cert.ios.install' : 'app.cert.android.install'), ...(IOS ? [t('app.cert.ios.trust')] : []), t('app.cert.reload'),
      ]} />
    </div>
  )
}

/** Install as an app, and alerts. Works on the phone and in a browser on the Mac. */
export function ThisApp() {
  const { t } = useI18n()
  const { prompt, worker, alerts } = usePwa()
  const alert = useAct(setAlerts)
  const add = useAct(install)
  const leave = useAct(async () => { await post('/phone/forget'); location.reload() })
  const isApp = installed()
  const untrusted = AWAY && worker === 'failed'
  // iPhones allow alerts only from the installed app.
  const canAlert = worker === 'ready' && !DEMO && 'PushManager' in window && (!IOS || isApp)
  if (!AWAY && !prompt && !isApp && !canAlert) return null
  return (
    <Section title={t('app.title')} hint={isApp ? undefined : t('app.hint')} className="lg:col-span-2">
      {untrusted ? <Certificate /> : !isApp && (prompt
        ? <Button className="w-fit" disabled={add.isPending} onClick={() => add.mutate()}><Download />{t('app.install')}</Button>
        : AWAY && <Steps items={IOS
          ? [<span key="s">{t('app.ios.share')} <Share className="mx-1 inline size-4 align-[-2px] text-brass" /></span>, <span key="a">{t('app.ios.add')} <SquarePlus className="mx-1 inline size-4 align-[-2px] text-brass" /></span>, t('app.ios.pair')]
          : [t('app.android.menu'), t('app.android.add')]} />)}
      {canAlert && (
        <Field orientation="horizontal" className="border-y py-3">
          <FieldContent><FieldLabel htmlFor="al">{t('app.alerts')}</FieldLabel><FieldDescription>{t('app.alerts.hint')}</FieldDescription></FieldContent>
          <Switch id="al" checked={alerts} disabled={alert.isPending} onCheckedChange={(on) => alert.mutate(on)} />
        </Field>
      )}
      {AWAY && <Confirm destructive title={t('app.leave.title')} body={t('app.leave.body')} action={t('app.leave')} onConfirm={() => leave.mutate()}><Button variant="ghost" size="sm" className="w-fit">{t('app.leave')}</Button></Confirm>}
    </Section>
  )
}
