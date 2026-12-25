import { Fingerprint, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { errorText, useAct } from '@/components/bits'
import { Mark } from '@/components/mark'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Switch } from '@/components/ui/switch'
import { DEMO, post, refresh, useGet, useLive, type ApiError, type AppState } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { installed, IOS, phoneName } from '@/lib/pwa'
import { go } from '@/lib/route'
import { QuietHours } from './assistant.tsx'
import { DnsWants } from './dns.tsx'

/** The doorway every outside screen stands in: a stepped portal on the malachite wall. */
function Portal({ children }: { children: ReactNode }) {
  const { lang, setLang } = useI18n()
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] bg-door pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-door-foreground">
      <header className="flex items-center justify-between [--ring:var(--door-brass)] px-5 py-4 sm:px-8">
        <span className="flex items-center gap-3 text-lg font-semibold"><Mark className="size-7 text-door-brass" />{lang === 'ar' ? 'بوابة' : 'Bawaba'}</span>
        <Button variant="ghost" size="sm" className="hover:bg-door-active hover:text-door-foreground" lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</Button>
      </header>
      <main className="flex flex-col items-center justify-center px-3 pb-10 sm:px-6">
        {/* Three steps up to the lintel, as over a Cairo Deco entrance. */}
        <div className="h-2.5 w-2/5 max-w-52 border border-b-0 border-door-brass/50" aria-hidden />
        <div className="h-2.5 w-3/5 max-w-80 border border-b-0 border-door-brass/50" aria-hidden />
        <div className="h-2.5 w-4/5 max-w-[26rem] border border-b-0 border-door-brass/50" aria-hidden />
        <div className="w-full max-w-[31rem] border border-door-brass/50 bg-background p-6 text-foreground sm:p-9">{children}</div>
      </main>
    </div>
  )
}

type Found = { family: string; model: string } | null

export function Connect({ state }: { state: AppState }) {
  const i = useI18n()
  const { t, duration, has } = i
  const [host, setHost] = useState(state.gateway ?? '192.168.1.1')
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)
  const [show, setShow] = useState(false)
  const [found, setFound] = useState<Found | undefined>()
  const [unreachable, setUnreachable] = useState(false)
  const pw = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    setFound(undefined); setUnreachable(false)
    const id = setTimeout(() => {
      post<Found>('/identify', { host }).then((f) => live && setFound(f), () => live && (setFound(null), setUnreachable(true)))
    }, 350)
    return () => { live = false; clearTimeout(id) }
  }, [host])

  const signIn = useAct(async (saved?: string) => {
    await (saved ? post('/connect-saved', { id: saved }) : post('/connect', { host, username, password, remember }))
    await refresh('/')
  })
  const trust = useAct(async () => { await post('/trust', { id: state.routers.find((r) => r.host === host)?.id }); signIn.reset() })
  const err = signIn.error as ApiError | null
  const tries = err?.detail?.attemptsLeft as number | undefined
  const wait = err?.detail?.seconds as number | undefined

  // Bawaba may be signing in by itself. The form steps aside until that ends, or until the owner wants another router.
  useGet<AppState>('/state', { every: DEMO ? undefined : 2_000 })
  const { auto } = state
  const saved = state.routers.find((r) => r.id === auto?.id)
  const [form, setForm] = useState(!auto?.trying)
  useEffect(() => { if (!auto?.trying) setForm(true) }, [auto?.trying])

  const submit = (e: FormEvent) => { e.preventDefault(); if (!password) return pw.current?.focus(); signIn.mutate(undefined) }

  if (!form) {
    return (
      <Portal>
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <LoaderCircle className="mb-4 size-9 animate-spin text-brass" strokeWidth={1.5} aria-hidden />
          <h1 role="status">{t('connect.auto')}</h1>
          <p className="max-w-full break-words text-muted-foreground">{t('connect.auto.to', { name: saved?.name ?? saved?.model ?? state.gateway ?? '' })}</p>
          <Button variant="ghost" className="mt-5" onClick={() => setForm(true)}>{t('connect.auto.other')}</Button>
        </div>
      </Portal>
    )
  }
  return (
    <Portal>
      <h1>{t('connect.title')}</h1>
      <p className="mt-1.5 min-h-12 text-muted-foreground" role="status">
        {found === undefined ? t('connect.searching') : found ? t('connect.found', { model: found.model, host }) : t(unreachable ? 'connect.nothing' : 'connect.unknown', { host })}
      </p>

      {state.routers.length > 0 && (
        <div className="mt-4 border-y py-4">
          <h2 className="text-sm">{t('connect.saved')}</h2>
          {auto?.code && !signIn.isPending && !err && <p role="status" className="mt-1.5 text-sm text-warn">{t('connect.auto.failed', { why: errorText({ code: auto.code } as ApiError, i) })}</p>}
          <ul className="mt-2 flex flex-col gap-2">
            {state.routers.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0"><span className="block truncate font-medium">{r.name ?? r.model}</span><span className="ltr text-sm text-muted-foreground">{r.host}</span></span>
                <Button variant="secondary" disabled={signIn.isPending} onClick={() => signIn.mutate(r.id)}>{t('connect.go')}</Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <form onSubmit={submit} className="mt-5">
        <FieldGroup>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="host">{t('connect.address')}</FieldLabel>
              <Input id="host" dir="ltr" inputMode="decimal" autoComplete="off" value={host} onChange={(e) => setHost(e.target.value.trim())} />
            </Field>
            <Field>
              <FieldLabel htmlFor="user">{t('connect.username')}</FieldLabel>
              <Input id="user" dir="ltr" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
            </Field>
          </div>
          <Field data-invalid={!!err || undefined}>
            <FieldLabel htmlFor="pw">{t('connect.password')}</FieldLabel>
            <InputGroup>
              <InputGroupInput ref={pw} id="pw" dir="ltr" type={show ? 'text' : 'password'} autoComplete="current-password" aria-invalid={!!err || undefined} aria-describedby="pw-hint" value={password} onChange={(e) => setPassword(e.target.value)} />
              <InputGroupAddon align="inline-end"><InputGroupButton onClick={() => setShow(!show)}>{t(show ? 'hide' : 'show')}</InputGroupButton></InputGroupAddon>
            </InputGroup>
            {err
              ? (
                <FieldError>
                  {errorText(err, { t, has })} {tries !== undefined && t('connect.tries', { n: tries })} {wait !== undefined && t('connect.wait', { time: duration(wait) })}
                  {err.code === 'cert_changed' && <Button type="button" variant="outline" size="sm" className="mt-2 flex" onClick={() => trust.mutate()}>{t('connect.trust')}</Button>}
                </FieldError>
              )
              : <FieldDescription id="pw-hint">{t('connect.password.hint')}</FieldDescription>}
          </Field>
          <Field orientation="horizontal">
            <Checkbox id="keep" checked={remember} onCheckedChange={(c) => setRemember(c === true)} />
            <FieldContent>
              <FieldLabel htmlFor="keep">{t('connect.remember')}</FieldLabel>
              <FieldDescription>{t('connect.remember.hint')}</FieldDescription>
            </FieldContent>
          </Field>
          <Button type="submit" size="lg" className="h-11" disabled={signIn.isPending || found === null}>
            {signIn.isPending && <LoaderCircle className="animate-spin" />}{t('connect.go')}
          </Button>
        </FieldGroup>
      </form>

      {found === null && !unreachable && (
        <div className="mt-6 border-t pt-4 text-sm">
          <h2 className="text-sm">{t('connect.models')}</h2>
          <p className="ltr mt-1 text-muted-foreground">{state.supported.flatMap((f) => f.models).join(', ')}</p>
        </div>
      )}
    </Portal>
  )
}

/** A phone that this Mac does not know yet. The QR code brings the pairing code along in the address. */
export function Pair() {
  const { t } = useI18n()
  const [code, setCode] = useState('')
  const [name, setName] = useState(phoneName)
  const pair = useAct(async (c: string) => {
    await post('/pair', { code: c, name })
    history.replaceState(null, '', '#/home')
    // A fresh load lets an iPhone read the install details that carry this pairing into the app.
    if (IOS && !installed()) location.reload(); else await refresh('/state')
  })
  // Scanning a second code while this page is open only changes the hash, so listen for that too.
  const seen = useRef('')
  const [moving, setMoving] = useState(() => new URLSearchParams(location.search).get('app'))
  useEffect(() => {
    if (moving) {
      history.replaceState(null, '', `${location.pathname}#/home`)
      void post('/pair', { app: moving }).then(() => refresh('/state')).catch(() => setMoving(null))
    }
    const scanned = () => {
      const c = location.hash.match(/^#pair=([A-Z0-9]{8})$/i)?.[1]
      if (c && c !== seen.current) { seen.current = c; setCode(c); pair.mutate(c) }
    }
    scanned()
    addEventListener('hashchange', scanned)
    return () => removeEventListener('hashchange', scanned)
  }, [])
  if (moving) return <Portal><LoaderCircle className="mx-auto my-16 size-8 animate-spin text-brass" /></Portal>
  return (
    <Portal>
      <form className="flex flex-col gap-6" onSubmit={(e) => { e.preventDefault(); pair.mutate(code) }}>
        <div><h1>{t('pair.title')}</h1><p className="mt-1.5 text-muted-foreground">{t('pair.intro')}</p></div>
        <FieldGroup>
          <Field><FieldLabel htmlFor="pc">{t('pair.code')}</FieldLabel><Input id="pc" dir="ltr" required maxLength={9} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} className="h-12 text-xl tracking-[0.12em] uppercase" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <Field><FieldLabel htmlFor="pn">{t('pair.name')}</FieldLabel><Input id="pn" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        </FieldGroup>
        <Button type="submit" size="lg" className="h-11" disabled={pair.isPending || code.replace(/\W/g, '').length !== 8}>{pair.isPending && <LoaderCircle className="animate-spin" />}{t('pair.go')}</Button>
      </form>
    </Portal>
  )
}

export function Locked() {
  const { t } = useI18n()
  const open = useAct(async () => { await post('/unlock'); await refresh('/') })
  return (
    <Portal>
      <div className="flex flex-col items-center gap-6 py-6 text-center">
        <Fingerprint className="size-12 text-brass" strokeWidth={1.25} />
        <h1>{t('connect.lock')}</h1>
        <Button size="lg" className="h-11 px-6" disabled={open.isPending} onClick={() => open.mutate()}>{t('connect.unlock')}</Button>
      </div>
    </Portal>
  )
}

export function Onboarding({ state }: { state: AppState }) {
  const { t } = useI18n()
  const caps = useLive('snapshot')?.capabilities ?? []
  const [dnsFilters, setFilters] = useState(state.settings.dnsFilters)
  const [auto, setAuto] = useState(state.settings.autopilot)
  const start = useAct(async () => {
    await post('/settings', { dnsFilters, autopilot: { on: auto.on, quietStart: auto.quietStart, quietEnd: auto.quietEnd }, onboarded: true })
    void post('/assistant/check').then(() => refresh('/assistant'), () => {})
    go('assistant')
    await refresh('/state')
  })
  return (
    <Portal>
      <h1 className="mb-7">{t('onboard.title')}</h1>
      <DnsWants value={dnsFilters} onChange={setFilters} />
      <div className="mt-4 border-t pt-6">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="auto" className="text-lg font-semibold">{t('onboard.auto')}</FieldLabel>
            <FieldDescription>{t(auto.on ? 'onboard.auto.on' : 'onboard.auto.off')}</FieldDescription>
          </FieldContent>
          <Switch id="auto" checked={auto.on} onCheckedChange={(on) => setAuto({ ...auto, on })} />
        </Field>
        {auto.on && caps.includes('setWifi') && (
          <fieldset className="mt-5 flex flex-col gap-2 transition-opacity duration-200 ease-out starting:opacity-0">
            <legend className="contents"><span className="text-sm font-medium">{t('onboard.quiet')}</span></legend>
            <QuietHours value={auto} onChange={(v) => setAuto({ ...auto, ...v })} />
            <p className="text-sm text-muted-foreground">{t('onboard.quiet.hint')}</p>
          </fieldset>
        )}
      </div>
      <Button size="lg" className="mt-7 h-11 w-full" disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending && <LoaderCircle className="animate-spin" />}{t('onboard.go')}</Button>
    </Portal>
  )
}
