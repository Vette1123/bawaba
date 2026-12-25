import { useTheme } from 'next-themes'
import { toast } from 'sonner'
import { Confirm, CopyButton, Page, Section, useAct } from '@/components/bits'
import { PairPhones, ThisApp } from '@/components/phone'
import type { ViewProps } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { get, post, refresh } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { AWAY } from '@/lib/pwa'
import type { Lang } from '@/lib/say'

function Snippet({ label, code }: { label: string; code: string }) {
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">{label}</p>
      <div className="flex items-start gap-2 rounded-md border bg-card p-3">
        <pre dir="ltr" className="min-w-0 flex-1 overflow-x-auto font-mono text-xs leading-relaxed">{code}</pre>
        <CopyButton text={code} variant="ghost" />
      </div>
    </div>
  )
}

export function Settings({ state, snapshot }: ViewProps) {
  const { t, lang, setLang, ago } = useI18n()
  const { theme, setTheme } = useTheme()
  const s = state.settings
  const save = useAct(async (x: Record<string, unknown>) => { await post('/settings', x); await refresh('/state') })
  const lock = useAct(async (on: boolean) => { await post('/settings/app-lock', { on }); await refresh('/state') })
  const lockNow = useAct(async () => { await post('/lock'); await refresh('/state') })
  const signOut = useAct(async () => {
    const left = (await post<{ left?: string[] }>('/disconnect'))?.left ?? []
    await refresh('/state')
    const m = t('set.signout.left', { names: left.join(', ') })
    if (left.length) toast.warning(m, { duration: m.length * 70 })
  })
  const forget = useAct(async (id: string) => { await post('/forget', { id }); await refresh('/state') })
  const cli = `${s.root}/server/cli.ts`

  return (
    <Page title={t('nav.settings')}>
      <div className="grid grid-cols-1 gap-x-14 gap-y-12 lg:grid-cols-2">
        <Section title={t('set.look')}>
          <div className="divide-y border-y">
            <Field orientation="horizontal" className="flex-wrap justify-between py-3">
              <span className="font-medium">{t('set.language')}</span>
              <ToggleGroup type="single" variant="outline" aria-label={t('set.language')} value={lang} onValueChange={(v) => v && setLang(v as Lang)}><ToggleGroupItem value="en" lang="en">English</ToggleGroupItem><ToggleGroupItem value="ar" lang="ar">العربية</ToggleGroupItem></ToggleGroup>
            </Field>
            <Field orientation="horizontal" className="flex-wrap justify-between py-3">
              <span className="font-medium">{t('set.theme')}</span>
              <ToggleGroup type="single" variant="outline" aria-label={t('set.theme')} value={theme} onValueChange={(v) => v && setTheme(v)}>{(['system', 'light', 'dark'] as const).map((v) => <ToggleGroupItem key={v} value={v}>{t(`set.theme.${v}`)}</ToggleGroupItem>)}</ToggleGroup>
            </Field>
          </div>
        </Section>

        <Section title={t('set.privacy')}>
          <div className="divide-y border-y">
            <Field orientation="horizontal" className="py-3">
              <FieldContent><FieldLabel htmlFor="nt">{t('set.notify')}</FieldLabel></FieldContent>
              <Switch id="nt" checked={s.notifications} onCheckedChange={(notifications) => save.mutate({ notifications })} />
            </Field>
            {!AWAY && <Field orientation="horizontal" className="py-3">
              <FieldContent><FieldLabel htmlFor="lk">{t('set.lock')}</FieldLabel><FieldDescription>{t('set.lock.hint')}</FieldDescription></FieldContent>
              {s.appLock && <Button variant="ghost" size="sm" onClick={() => lockNow.mutate()}>{t('set.lock.now')}</Button>}
              <Switch id="lk" checked={s.appLock} disabled={lock.isPending} onCheckedChange={(on) => lock.mutate(on)} />
            </Field>}
          </div>
        </Section>

        {!AWAY && <PairPhones />}
        <ThisApp />

        <Section title={t('set.ai')} hint={t('set.ai.hint')} className="lg:col-span-2">
          <ToggleGroup type="single" variant="outline" className="flex-wrap" aria-label={t('set.ai')} value={s.ai} onValueChange={(ai) => ai && save.mutate({ ai })}>
            {(['off', 'read', 'full'] as const).map((v) => <ToggleGroupItem key={v} value={v}>{t(`set.ai.${v}`)}</ToggleGroupItem>)}
          </ToggleGroup>
          {s.ai !== 'off' && !AWAY && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Snippet label={t('set.ai.claude')} code={`claude mcp add bawaba -- node "${cli}" mcp`} />
              <Snippet label={t('set.ai.json')} code={JSON.stringify({ mcpServers: { bawaba: { command: 'node', args: [cli, 'mcp'] } } }, null, 2)} />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-4">
            <CopyButton label={t('set.ai.copy')} text={async () => (await get<{ text: string }>('/report')).text} />
            <p className="text-sm text-muted-foreground">{t('set.ai.copy.hint')}</p>
          </div>
        </Section>

        <Section title={t('set.routers')} className="lg:col-span-2" actions={<Button variant="outline" onClick={() => signOut.mutate()}>{t('set.signout')}</Button>}>
          <ul className="divide-y border-y">
            {state.routers.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                <span className="min-w-0"><span className="block break-words font-medium">{r.name ?? r.model}</span><span className="text-sm text-muted-foreground"><span className="ltr">{r.host}</span>, {ago(r.last_used)}</span></span>
                <Confirm destructive title={t('set.forget.title', { name: r.name ?? r.model })} body={t(r.id === state.active && !snapshot?.error ? 'set.forget.body' : 'set.forget.body.lost')} action={t('set.forget')} onConfirm={() => forget.mutate(r.id)}><Button variant="ghost" size="sm">{t('set.forget')}</Button></Confirm>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </Page>
  )
}
