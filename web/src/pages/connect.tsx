import { useMutation } from '@tanstack/react-query'
import { cn } from 'cn'
import { ArrowLeft, ChevronRight, Eye, Fingerprint, LoaderCircle, Plus, Router, Wifi } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { errorText, useAct } from '@/components/bits'
import { Mark } from '@/components/mark'
import { routerName, type Saved } from '@/components/routers'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Switch } from '@/components/ui/switch'
import { APP, DEMO, post, refresh, useGet, useLive, type ApiError, type AppState, type Phone } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { installed, IOS, phoneName } from '@/lib/pwa'
import { go, href, openDetail, useDetail } from '@/lib/route'
import { QuietHours } from './assistant.tsx'
import { DnsWants } from './dns.tsx'

/** The doorway every outside screen stands in: a stepped portal on the malachite wall. */
/** Every screen with made-up answers, for a phone with no router or no password at hand. The website has its own demo. */
function TryDemo() {
  const { t } = useI18n()
  return APP && !DEMO ? <Button asChild variant="link" className="mt-3 h-11 w-full underline"><a href="?demo#/home">{t('app.demo.try')}</a></Button> : null
}

function Portal({ children }: { children: ReactNode }) {
  const { lang, setLang } = useI18n()
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] bg-door pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-door-foreground">
      {/* In the app the page runs up behind Android's clock. */}
      <div className="fixed inset-x-0 top-0 z-20 h-[env(safe-area-inset-top)] bg-door" aria-hidden />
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
  const { t, duration, has, ago } = i
  const here = state.routers.find((r) => r.here)
  // Follows the network until the owner types another address.
  const [typed, setTyped] = useState<string | null>(null)
  const host = typed ?? state.gateway ?? '192.168.1.1'
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [remember, setRemember] = useState(true)
  const [show, setShow] = useState(false)
  const [found, setFound] = useState<Found | undefined>()
  const [unreachable, setUnreachable] = useState(false)
  // Someone with a saved router here wants that one. The form is for a new one, or for a password that changed.
  // Opened over the list, it is in the address, so the phone's back button closes it.
  const [first] = useState(!here)
  const adding = useDetail() === 'new', form = first || adding
  const open = () => { if (!form) openDetail('connect', 'new') }
  const section = useRef<HTMLElement>(null)
  // In the app the router is found and nearly always says "admin", so a first sign-in is one password. The rest is a tap away.
  const [more, setMore] = useState(!APP)
  const pw = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    setFound(undefined); setUnreachable(false)
    const id = setTimeout(() => {
      post<Found>('/identify', { host }).then((f) => live && setFound(f), () => live && (setFound(null), setUnreachable(true)))
    }, 350)
    return () => { live = false; clearTimeout(id) }
  }, [host])

  /** Everything but the password is known already. */
  const [picked, setPicked] = useState<string | null>(null)
  const retry = state.routers.find((r) => r.id === picked && r.host === host && r.saved && r.refused)
  const fill = (r: Saved) => {
    setPicked(r.id)
    setTyped(r.host); setUsername(r.username ?? 'admin'); setName(r.name ?? ''); setPassword(''); open()
    setTimeout(() => pw.current?.focus(), 0)
  }
  // After the page's own jump to the top, which comes with the new address.
  useEffect(() => {
    if (!adding) return
    const id = setTimeout(() => { section.current?.scrollIntoView({ block: 'start' }); if (picked) pw.current?.focus() }, 0)
    return () => clearTimeout(id)
  }, [adding, picked])
  const signIn = useMutation<void, ApiError, Saved | 'form' | 'watch' | 'again'>({
    mutationFn: async (to) => {
      await (to === 'form' ? post('/connect', { host, username, password, remember, name }) : to === 'watch' ? post('/connect', { host, name, watch: true }) : post('/connect-saved', to === 'again' ? { id: retry?.id, again: true } : { id: to.id }))
      if (location.hash.startsWith(href('connect'))) go('home')
      await refresh('/')
    },
    onError: (e, to) => { if (typeof to === 'object' && e.code === 'bad_credentials') { fill(to); void refresh('/state') } },
  })
  const tried = signIn.variables, err = signIn.error
  const tile = typeof tried === 'object' && err?.code !== 'bad_credentials' ? tried : null
  const trust = useAct(async () => { await post('/trust', { id: err?.detail?.id }); signIn.reset() })
  const why = err && (
    <>
      {errorText(err, { t, has })} {err.detail?.attemptsLeft !== undefined && t('connect.tries', { n: err.detail.attemptsLeft as number })} {err.detail?.seconds !== undefined && t('connect.wait', { time: duration(err.detail.seconds as number) })}
      {err.code === 'cert_changed' && !!err.detail?.id && <Button type="button" variant="outline" size="sm" className="mt-2 flex" onClick={() => trust.mutate()}>{t('connect.trust')}</Button>}
    </>
  )

  // Bawaba may be signing in by itself. The page steps aside until that ends, or until the owner wants another router.
  useGet<AppState>('/state', { every: DEMO ? undefined : 2_000 })
  const { auto } = state
  const saved = state.routers.find((r) => r.id === auto?.id)
  const [waiting, setWaiting] = useState(!!auto?.trying)
  useEffect(() => { if (!auto?.trying) setWaiting(false) }, [auto?.trying])

  const submit = (e: FormEvent) => { e.preventDefault(); if (!password) return pw.current?.focus(); signIn.mutate('form') }
  // No driver signs in to this one, or nothing with a page answers: this Mac can still look after the network itself.
  const watchOnly = found?.family === 'any' || (unreachable && host === state.gateway)
  // With the keyboard open, the line at the top is out of sight, and both buttons are off.
  const wrong = found === null && !watchOnly

  if (waiting) {
    return (
      <Portal>
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <LoaderCircle className="mb-4 size-9 animate-spin text-brass" strokeWidth={1.5} aria-hidden />
          <h1 role="status">{t('connect.auto')}</h1>
          <p className="max-w-full break-words text-muted-foreground">{t('connect.auto.to', { name: saved ? routerName(saved) : state.gateway ?? '' })}</p>
          <Button variant="ghost" className="mt-5" onClick={() => setWaiting(false)}>{t('connect.auto.other')}</Button>
        </div>
      </Portal>
    )
  }
  return (
    <Portal>
      {state.active && <Button variant="ghost" size="sm" className="-ms-3 mb-3" onClick={() => go('home')}><ArrowLeft className="rtl:rotate-180" aria-hidden />{t('back')}</Button>}
      {state.routers.length > 0 && (
        <section>
          <h1>{t('routers.title')}</h1>
          <p className="mt-1.5 text-muted-foreground" role="status">
            {auto?.code && !signIn.isPending && !err ? t('connect.auto.failed', { why: errorText({ code: auto.code } as ApiError, i) }) : here ? t('routers.on', { name: routerName(here) }) : t('routers.elsewhere')}
          </p>
          <ul className="mt-4 divide-y border-y">
            {[...state.routers].sort((a, b) => Number(b.here) - Number(a.here)).map((r) => {
              const busy = signIn.isPending && typeof tried === 'object' && tried.id === r.id
              return (
                <li key={r.id}>
                  <button
                    type="button" disabled={signIn.isPending} onClick={() => (r.id === state.active ? go('home') : r.saved && !r.refused ? signIn.mutate(r) : fill(r))}
                    className="group -mx-3 flex min-h-16 w-[calc(100%+1.5rem)] items-center gap-3 rounded-md px-3 py-3 text-start transition-[background-color,scale] duration-150 hover:bg-accent active:scale-[0.99] disabled:pointer-events-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span dir="auto" className="min-w-0 font-medium [overflow-wrap:anywhere]">{routerName(r)}</span>
                        {r.id === state.active ? <Badge variant="secondary">{t(r.family === 'any' ? 'routers.using' : 'routers.active')}</Badge> : r.here && <Badge variant="outline">{t('routers.here')}</Badge>}
                      </span>
                      <span className="block text-sm text-muted-foreground">
                        <span className="ltr">{r.name ? `${r.model} · ${r.host}` : r.host}</span> · {r.refused ? t('routers.refused') : r.saved ? ago(r.last_used) : t('routers.unsaved')}
                      </span>
                    </span>
                    {busy ? <LoaderCircle className="size-5 shrink-0 animate-spin text-brass" aria-hidden /> : <ChevronRight className="size-5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" aria-hidden />}
                  </button>
                  {tile?.id === r.id && err && <FieldError className="pb-3">{why}</FieldError>}
                </li>
              )
            })}
          </ul>
          {!form && <Button variant="outline" size="lg" className="mt-5 h-11 w-full" onClick={open}><Plus aria-hidden />{t('routers.add')}</Button>}
        </section>
      )}

      {form && (
        <section ref={section} className={cn('scroll-mt-[calc(env(safe-area-inset-top)+1rem)]', state.routers.length > 0 && 'mt-8')}>
          {state.routers.length > 0 ? <h2>{t('routers.add')}</h2> : <h1>{t('connect.title')}</h1>}
          <p className="mt-1.5 min-h-12 text-muted-foreground" role="status">
            {found === undefined ? t('connect.searching') : found?.family === 'any' ? t('connect.unknown', { host }) : found ? t('connect.found', { model: found.model, host }) : t('connect.nothing', { host })}
          </p>
          <form onSubmit={submit} className="mt-4">
            <FieldGroup>
              {(more || unreachable || watchOnly) && <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="host">{t('connect.address')}</FieldLabel>
                  <Input id="host" dir="ltr" inputMode="decimal" autoComplete="off" value={host} onChange={(e) => setTyped(e.target.value.trim())} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="name">{t('connect.name')} <span className="font-normal text-muted-foreground">{t('optional')}</span></FieldLabel>
                  <Input id="name" dir="auto" autoComplete="off" maxLength={40} placeholder={t('connect.name.example')} value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              </div>}
              {!watchOnly && (
                <>
                  {/* Above the field, where a phone's keyboard cannot cover it. */}
                  {err && !tile && tried !== 'watch' && <FieldError id="pw-error" className="-mb-3">{why}</FieldError>}
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                    {more && <Field>
                      <FieldLabel htmlFor="user">{t('connect.username')}</FieldLabel>
                      <Input id="user" dir="ltr" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
                    </Field>}
                    <Field data-invalid={(!!err && !tile) || undefined}>
                      <FieldLabel htmlFor="pw">{t('connect.password')}</FieldLabel>
                      <InputGroup>
                        <InputGroupInput ref={pw} id="pw" dir="ltr" type={show ? 'text' : 'password'} autoComplete="current-password" aria-invalid={(!!err && !tile) || undefined} aria-describedby={err && !tile ? 'pw-error pw-hint' : 'pw-hint'} value={password} onChange={(e) => setPassword(e.target.value)} />
                        <InputGroupAddon align="inline-end"><InputGroupButton onClick={() => setShow(!show)}>{t(show ? 'hide' : 'show')}</InputGroupButton></InputGroupAddon>
                      </InputGroup>
                    </Field>
                  </div>
                  <FieldDescription id="pw-hint" className="-mt-3">{t('connect.password.hint')}</FieldDescription>
                  {!more && <Button type="button" variant="ghost" size="sm" className="-ms-3 -mt-3 min-h-11 self-start" onClick={() => { setMore(true); setTimeout(() => document.getElementById('user')?.focus(), 0) }}>{t('connect.more')}</Button>}
                  {retry && (
                    <div className="border-y py-4 text-sm">
                      <p className="text-muted-foreground">{t('routers.again.hint')}</p>
                      <Button type="button" variant="outline" className="mt-2" disabled={signIn.isPending} onClick={() => signIn.mutate('again')}>{signIn.isPending && tried === 'again' && <LoaderCircle className="animate-spin" />}{t('routers.again')}</Button>
                    </div>
                  )}
                  <Field orientation="horizontal">
                    <Checkbox id="keep" checked={remember} onCheckedChange={(c) => setRemember(c === true)} />
                    <FieldContent>
                      <FieldLabel htmlFor="keep">{t('connect.remember')}</FieldLabel>
                      <FieldDescription>{t('connect.remember.hint')}</FieldDescription>
                    </FieldContent>
                  </Field>
                  <Button type="submit" size="lg" className="h-11" disabled={signIn.isPending || !found}>
                    {signIn.isPending && tried === 'form' && <LoaderCircle className="animate-spin" />}{t('connect.go')}
                  </Button>
                </>
              )}
            </FieldGroup>
          </form>
          <div className={watchOnly ? 'mt-5' : 'mt-6 border-t pt-5'}>
            <Button type="button" variant={watchOnly ? 'default' : 'outline'} size="lg" className="h-11 w-full" disabled={signIn.isPending || (!found && !watchOnly)} onClick={() => signIn.mutate('watch')}>
              {signIn.isPending && tried === 'watch' ? <LoaderCircle className="animate-spin" /> : <Eye aria-hidden />}{t('connect.watch')}
            </Button>
            {err && tried === 'watch' ? <FieldError className="mt-2">{why}</FieldError> : <p className="mt-2 text-sm text-muted-foreground">{wrong ? t('connect.nothing', { host }) : t('connect.watch.hint')}</p>}
            {found?.family === 'any' && (
              <p className="mt-3 text-sm">
                <a className="font-medium underline underline-offset-4" target="_blank" rel="noreferrer" href={`https://github.com/Vette1123/bawaba/issues/new?title=${encodeURIComponent(`Router support: ${found.model === 'Router' ? '(model)' : found.model}`)}`}>{t('connect.ask')}</a>
              </p>
            )}
            {!state.routers.length && <TryDemo />}
          </div>
        </section>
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

/** In the app: the two things Android can hold back before there is a router to sign in to. */
export function Reach({ phone }: { phone: Phone }) {
  const { t } = useI18n()
  const what = phone.wifi ? 'allow' : 'wifi'
  const Icon = phone.wifi ? Router : Wifi
  const open = useAct(async () => { const p = await import('@/lib/phone'); await (phone.wifi ? p.allow('network') : p.settings('wifi')) })
  return (
    <Portal>
      <div className="flex flex-col items-center gap-2 py-6 text-center">
        <Icon className="mb-4 size-12 text-brass" strokeWidth={1.25} aria-hidden />
        <h1 className="text-balance">{t(`reach.${what}`)}</h1>
        <p className="max-w-[42ch] text-pretty text-muted-foreground">{t(`reach.${what}.why`)}</p>
        <Button size="lg" className="mt-5 h-11 px-6" disabled={open.isPending} onClick={() => open.mutate()}>{t(`reach.${what}.go`)}</Button>
        <TryDemo />
      </div>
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
  const phone = useLive('phone')
  const ask = APP && phone?.alerts === false
  const [dnsFilters, setFilters] = useState(state.settings.dnsFilters)
  const [auto, setAuto] = useState(state.settings.autopilot)
  const start = useAct(async () => {
    await post('/settings', { dnsFilters, autopilot: { on: auto.on, quietStart: auto.quietStart, quietEnd: auto.quietEnd }, onboarded: true })
    if (ask) await (await import('@/lib/phone')).allow('alerts')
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
      {ask && <p className="mt-6 border-t pt-5 text-sm text-muted-foreground">{t('onboard.alerts')}</p>}
      <Button size="lg" className="mt-7 h-11 w-full" disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending && <LoaderCircle className="animate-spin" />}{t('onboard.go')}</Button>
    </Portal>
  )
}
