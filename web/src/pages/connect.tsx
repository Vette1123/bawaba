import { useIsMutating, useMutation, type UseMutationResult } from '@tanstack/react-query'
import { cn } from 'cn'
import { ArrowLeft, ChevronRight, Eye, Fingerprint, LoaderCircle, Plus, RefreshCw, Router, Wifi } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { errorText, useAct } from '@/components/bits'
import { Mark } from '@/components/mark'
import { AskSupport, isWatched, routerName, useActive, useWatching, type Saved } from '@/components/routers'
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
import { closeDetail, go, goBack, href, openDetail, useDetail, useRoute } from '@/lib/route'
import { QuietHours } from './assistant.tsx'
import { DnsWants } from './dns.tsx'

/** Every screen with made-up answers, for a phone with no router or no password at hand. The website has its own demo. */
function TryDemo() {
  const { t } = useI18n()
  return APP && !DEMO ? <Button asChild variant="link" className="mt-3 h-11 w-full underline"><a href="?demo#/home">{t('app.demo.try')}</a></Button> : null
}

/** The doorway every outside screen stands in: a stepped portal on the malachite wall. */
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
type Try = { by: 'saved'; router: Saved; again?: true; sure?: true; always?: true } | { by: 'form' | 'watch'; body: object }

/**
 * The router whose saved password waits for the owner's word, because it does not say which one it is. The page is opened
 * on one with a good password only to ask that, `waiting` is the one Bawaba did not dare to sign in to by itself.
 */
export function inDoubt(routers: Saved[], opened: string | null, waiting: string | null, tried?: Try, code?: string) {
  if (code === 'bad_credentials') return
  if (tried) return tried.by === 'saved' && (tried.sure || code === 'unsure') ? tried.router : undefined
  return routers.find((r) => r.id === (opened ?? waiting) && r.saved && !r.refused && r.family !== 'any')
}

export function Connect({ state: live }: { state: AppState }) {
  const i = useI18n()
  // Signing in replaces the entry this page was opened on. The page keeps what it showed until that is over.
  const [state, setState] = useState(live), signing = useIsMutating({ mutationKey: ['sign-in'] }) > 0
  if (!signing && state !== live) setState(live)
  const { t, duration, has, ago, list } = i
  const active = useActive(state), inUse = state.routers.find((r) => r.id === state.active)
  const here = state.routers.find((r) => r.here && r.family !== 'any') ?? state.routers.find((r) => r.here), watched = !!inUse && isWatched(inUse)
  const routers = [...state.routers].sort((a, b) => Number(b.here) - Number(a.here))
  // A router that is only watched opens on the password. With a saved one here the list comes first, and the form
  // over it is in the address, so the phone's back button closes it.
  const [start] = useState(() => (!here ? 'new' : isWatched(here) || watched ? here.id : null))
  const route = useRoute(), detail = useDetail()
  const over = route === 'connect' && (detail === 'new' || state.routers.some((r) => r.id === detail)) ? detail : null
  const at = over ?? start
  const open = (id: string) => { if (id !== at) openDetail('connect', id) }

  const signIn = useMutation<void, ApiError, Try>({
    mutationKey: ['sign-in'],
    mutationFn: async (to) => {
      await (to.by === 'saved' ? post('/connect-saved', { id: to.router.id, again: to.again, sure: to.sure }) : post('/connect', to.body))
      if (to.by === 'saved' && to.always) await post('/router/always', { id: to.router.id, on: true })
      if (location.hash.startsWith(href('connect'))) goBack()
      await refresh('/')
      // The page behind looks almost the same with the password as without it, so say that it worked.
      if (inUse && watched) toast.success(t('routers.now', { name: list([routerName(inUse)]) }))
    },
    onError: (e, to) => { if (to.by === 'saved' && ['bad_credentials', 'unsure'].includes(e.code)) { open(to.router.id); void refresh('/state') } },
  })
  const tried = signIn.variables, err = signIn.error
  // Back on the phone leaves a question or a form without a word to it, and what went wrong there stays there.
  useEffect(() => { if (!over) signIn.reset() }, [over])
  const tile = tried?.by === 'saved' && !tried.again && err && err.code !== 'bad_credentials' ? tried.router : null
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
  const [others, setOthers] = useState(false)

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

  const back = over && over !== start ? () => closeDetail('connect') : inUse ? goBack : null
  const goesBack = back && <Button variant="ghost" className="-ms-2.5 -mt-2 mb-2 h-11" onClick={() => { signIn.reset(); back() }}><ArrowLeft className="rtl:rotate-180" aria-hidden />{t('back')}</Button>

  const doubt = inDoubt(state.routers, over, at === null && !others && auto?.code === 'unsure' ? auto.id : null, tried, err?.code)
  if (doubt) {
    const say = (always?: true) => signIn.mutate({ by: 'saved', router: doubt, again: true, sure: true, always })
    const spin = (always: boolean) => signIn.isPending && tried?.by === 'saved' && !!tried.always === always && <LoaderCircle className="animate-spin" aria-hidden />
    return (
      <Portal>
        {goesBack}
        <h1>{t('connect.unsure')}</h1>
        <p className="mt-2 text-muted-foreground [overflow-wrap:anywhere]">{t('connect.unsure.body', { name: list([routerName(doubt)]) })}</p>
        <div className="mt-6 flex flex-col gap-3">
          <Button size="lg" className="h-11" disabled={signIn.isPending} onClick={() => say(true)}>{spin(true)}{t('connect.unsure.always')}</Button>
          <Button size="lg" variant="outline" className="h-11" disabled={signIn.isPending} onClick={() => say()}>{spin(false)}{t('connect.unsure.once')}</Button>
        </div>
        {why && err?.code !== 'unsure' && <FieldError className="mt-4">{why}</FieldError>}
        <p className="mt-4 text-sm text-muted-foreground">{t('connect.unsure.hint')}</p>
        <Button variant="ghost" className="mt-4 -ms-2.5 h-11" disabled={signIn.isPending} onClick={() => { signIn.reset(); setOthers(true); if (start) openDetail('connect', 'new'); else if (over) go('connect') }}>{t('connect.auto.other')}</Button>
      </Portal>
    )
  }

  // Under the password of the router here, the others are still one tap away. Over the list, going back shows them.
  const listed = at === null ? routers : over ? [] : routers.filter((r) => r.id !== at)
  const Title = at === null ? 'h1' : 'h2'
  return (
    <Portal>
      {goesBack}
      {at !== null && <SignIn key={at} state={state} router={state.routers.find((r) => r.id === at)} asked={!!over || !!state.active} signIn={signIn} why={tile ? null : why} />}
      {listed.length > 0 && (
        <section className={cn(at !== null && 'mt-9')}>
          <Title>{t(here && at !== null ? 'routers.others' : 'routers.title')}</Title>
          {(at === null || !here) && !(state.active && !active) && <p className="mt-1.5 text-muted-foreground" role="status">
            {auto?.code && auto.code !== 'unsure' && !signIn.isPending && !err ? t('connect.auto.failed', { why: errorText({ code: auto.code } as ApiError, i) }) : here ? t('routers.on', { name: routerName(here) }) : t('routers.elsewhere')}
          </p>}
          <ul className="mt-4 divide-y border-y">
            {listed.map((r) => {
              const busy = signIn.isPending && tried?.by === 'saved' && tried.router.id === r.id
              return (
                <li key={r.id}>
                  <button
                    type="button" disabled={signIn.isPending}
                    onClick={() => { signIn.reset(); if (r.id === active && !isWatched(r)) goBack(); else if (r.saved && !r.refused && r.family !== 'any') signIn.mutate({ by: 'saved', router: r }); else open(r.id) }}
                    className="group -mx-3 flex min-h-16 w-[calc(100%+1.5rem)] items-center gap-3 rounded-md px-3 py-3 text-start transition-[background-color,scale] duration-150 hover:bg-accent active:scale-[0.99] disabled:pointer-events-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span dir="auto" className="min-w-0 font-medium [overflow-wrap:anywhere]">{routerName(r)}</span>
                        {r.id === active ? <Badge variant="secondary">{t(isWatched(r) ? 'routers.using' : 'routers.active')}</Badge> : r.here && r.id !== state.active && <Badge variant="outline">{t('routers.here')}</Badge>}
                      </span>
                      <span className="block text-sm text-muted-foreground">
                        <span className="ltr">{r.name ? `${r.model} · ${r.host}` : r.host}</span> · {r.refused ? t('routers.refused') : r.saved && r.family !== 'any' ? ago(r.last_used) : t('routers.unsaved')}
                      </span>
                    </span>
                    {busy ? <LoaderCircle className="size-5 shrink-0 animate-spin text-brass" aria-hidden /> : <ChevronRight className="size-5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" aria-hidden />}
                  </button>
                  {tile?.id === r.id && <FieldError className="pb-3">{why}</FieldError>}
                </li>
              )
            })}
          </ul>
          {at === null && <Button variant="outline" size="lg" className="mt-5 h-11 w-full" onClick={() => { signIn.reset(); open('new') }}><Plus aria-hidden />{t('routers.add')}</Button>}
        </section>
      )}
    </Portal>
  )
}

/** The password of one router. The rest is found by itself and nearly always right, so it stays folded until someone has to change it. */
function SignIn({ state, router, asked, signIn, why }: { state: AppState; router?: Saved; asked: boolean; signIn: UseMutationResult<void, ApiError, Try>; why: ReactNode }) {
  const { t, list } = useI18n(), active = useActive(state)
  // Follows the network until the owner types another address.
  const [typed, setTyped] = useState<string | null>(router?.host ?? null)
  const host = typed ?? state.gateway ?? '192.168.1.1'
  const [username, setUsername] = useState(router?.username ?? 'admin')
  const [password, setPassword] = useState('')
  const [name, setName] = useState(router?.name ?? '')
  const [remember, setRemember] = useState(true)
  const [show, setShow] = useState(false)
  const [found, setFound] = useState<Found | undefined>()
  const [look, setLook] = useState(0)
  const [more, setMore] = useState(false)
  const [different, setDifferent] = useState(false)
  const pw = useRef<HTMLInputElement>(null)

  // A router that is restarting answers again after a while, so a miss is not the last word.
  useEffect(() => {
    let live = true, id = setTimeout(ask, 350)
    setFound(undefined)
    function ask() {
      post<Found>('/identify', { host }).then((f) => { if (live) { setFound(f); if (f?.family === 'any') setMore(true) } }, () => { if (live) { setFound(null); setMore(true); id = setTimeout(ask, 8_000) } })
    }
    return () => { live = false; clearTimeout(id) }
  }, [host, look])
  // Someone who came for the password can type it at once. A first visit on a phone starts without the keyboard.
  useEffect(() => {
    scrollTo(0, 0)
    const id = setTimeout(() => { if (asked || matchMedia('(pointer: fine)').matches) pw.current?.focus({ preventScroll: !asked }) }, 0)
    return () => clearTimeout(id)
  }, [])

  const by = signIn.variables?.by, busy = signIn.isPending
  const failed = why && by !== 'watch'
  // Typing over the refused one is the next thing to do.
  useEffect(() => { if (failed) { pw.current?.focus(); pw.current?.select() } }, [signIn.error])
  // No driver signs in to this one, but this Mac can still look after the network itself.
  const unsupported = found?.family === 'any', missing = found === null
  const watching = state.routers.find((r) => r.id === state.active)
  const already = !!watching && isWatched(watching) && watching.host === host
  // "Add a router" on the Wi-Fi of one that is here already. Asking for its password again would look like being signed out.
  // Many homes use the same address, so another kind of router there is not it, and the owner can say so for the same kind.
  const mine = router || different ? undefined : state.routers.find((r) => r.here && r.host === host && r.family !== 'any' && (!found || found.family === r.family))
  const signedIn = !!mine && mine.id === active && !isWatched(mine)
  const kept = router?.saved && router.family !== 'any' && router.host === host
  const model = found?.model ?? (router?.host === host ? router.model : undefined)
  const submit = (e: FormEvent) => { e.preventDefault(); if (mine) return; if (!password) return pw.current?.focus(); signIn.mutate({ by: 'form', body: { host, username, password, remember, name } }) }

  return (
    <section className="transition-opacity duration-200 ease-out starting:opacity-0">
      <h1 className="break-words">{router?.name ? t('connect.title.to', { name: list([router.name]) }) : t(state.routers.length && !router ? 'routers.add' : 'connect.title')}</h1>
      <div className={cn('mt-4 flex min-h-18 items-center gap-3 border-y py-3', (missing || unsupported) && 'max-sm:flex-wrap')}>
        <Router className={cn('size-6 shrink-0', missing ? 'text-muted-foreground' : 'text-brass')} strokeWidth={1.5} aria-hidden />
        <div role="status" className={cn('min-w-0 flex-1', (missing || unsupported) && 'max-sm:basis-52')}>
          {model && !missing && <p dir="auto" className="font-medium [overflow-wrap:anywhere] rtl:text-right">{model}</p>}
          <p className={cn('text-sm', !missing && 'text-muted-foreground')}>{found === undefined ? t('connect.searching') : missing ? t('connect.nothing', { host }) : unsupported ? t('connect.unknown', { host }) : t('connect.found', { host, user: username || '–' })}</p>
        </div>
        {missing || unsupported
          ? <Button type="button" variant="outline" className="h-11 shrink-0 max-sm:ms-9 sm:h-9" onClick={() => setLook(look + 1)}><RefreshCw aria-hidden />{t('connect.look')}</Button>
          : !more && !mine && <Button type="button" variant="ghost" className="-me-2.5 h-11 shrink-0" aria-label={t('connect.more')} onClick={() => { setMore(true); setTimeout(() => document.getElementById('user')?.focus(), 0) }}>{t('connect.change')}</Button>}
      </div>
      <form onSubmit={submit} className="mt-6">
        <FieldGroup>
          {(more || mine) && (
            <div className="grid grid-cols-1 gap-5 transition-opacity duration-200 ease-out sm:grid-cols-2 starting:opacity-0">
              <Field>
                <FieldLabel htmlFor="host">{t('connect.address')}</FieldLabel>
                <Input id="host" dir="ltr" inputMode="decimal" autoComplete="off" value={host} onChange={(e) => { setMore(true); setTyped(e.target.value.trim()) }} />
              </Field>
              {!unsupported && !mine && <Field>
                <FieldLabel htmlFor="user">{t('connect.username')}</FieldLabel>
                <Input id="user" dir="ltr" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
              </Field>}
              {!mine && <Field className={cn(!unsupported && 'sm:col-span-2')}>
                <FieldLabel htmlFor="name">{t('connect.name')} <span className="font-normal text-muted-foreground">{t('optional')}</span></FieldLabel>
                <Input id="name" dir="auto" autoComplete="off" maxLength={40} placeholder={t('connect.name.example')} value={name} onChange={(e) => setName(e.target.value)} />
              </Field>}
            </div>
          )}
          {mine && (
            <div className="flex flex-col gap-4">
              <p className="text-muted-foreground [overflow-wrap:anywhere]">{t('connect.mine', { name: list([routerName(mine)]) })}</p>
              {failed && <FieldError>{why}</FieldError>}
              {!signedIn && (
                <Button type="button" size="lg" className="h-auto min-h-11 whitespace-normal py-2" disabled={busy} onClick={() => (mine.saved && !mine.refused ? signIn.mutate({ by: 'saved', router: mine, again: true }) : openDetail('connect', mine.id))}>
                  {busy && by === 'saved' && <LoaderCircle className="animate-spin" aria-hidden />}<span className="min-w-0 [overflow-wrap:anywhere]">{t('connect.title.to', { name: list([routerName(mine)]) })}</span>
                </Button>
              )}
              {!signedIn && <Button type="button" variant="ghost" className="-mt-1 h-11" disabled={busy} onClick={() => { setDifferent(true); setTimeout(() => pw.current?.focus(), 0) }}>{t('connect.mine.other')}</Button>}
            </div>
          )}
          {!unsupported && !mine && (
            <>
              {/* Above the field, where a phone's keyboard cannot cover it. */}
              {failed && <FieldError id="pw-error" className="-mb-3">{why}</FieldError>}
              <Field data-invalid={!!failed || undefined}>
                <FieldLabel htmlFor="pw">{t('connect.password')}</FieldLabel>
                <InputGroup className="h-11">
                  <InputGroupInput ref={pw} id="pw" dir="ltr" type={show ? 'text' : 'password'} autoComplete="current-password" aria-invalid={!!failed || undefined} aria-describedby={failed ? 'pw-error pw-hint' : 'pw-hint'} value={password} onChange={(e) => setPassword(e.target.value)} />
                  <InputGroupAddon align="inline-end"><InputGroupButton onClick={() => setShow(!show)}>{t(show ? 'hide' : 'show')}</InputGroupButton></InputGroupAddon>
                </InputGroup>
                <FieldDescription id="pw-hint">{t('connect.password.hint')}</FieldDescription>
              </Field>
              {kept && (
                <div className="border-y py-4 text-sm">
                  {router!.refused && <p className="mb-2 text-muted-foreground">{t('routers.again.hint')}</p>}
                  <Button type="button" variant="outline" className={cn('h-11', !router!.refused && 'w-full')} disabled={busy} onClick={() => signIn.mutate({ by: 'saved', router: router!, again: true })}>{busy && by === 'saved' && <LoaderCircle className="animate-spin" />}{t(router!.refused ? 'routers.again' : 'routers.use')}</Button>
                </div>
              )}
              <Field orientation="horizontal">
                <Checkbox id="keep" checked={remember} onCheckedChange={(c) => setRemember(c === true)} />
                <FieldContent>
                  <FieldLabel htmlFor="keep">{t('connect.remember')}</FieldLabel>
                  <FieldDescription>{t('connect.remember.hint')}</FieldDescription>
                </FieldContent>
              </Field>
              <Button type="submit" size="lg" className="h-11" disabled={busy || !found}>
                {busy && by === 'form' && <LoaderCircle className="animate-spin" />}{t('connect.go')}
              </Button>
            </>
          )}
        </FieldGroup>
      </form>
      {(!already || unsupported) && !signedIn && (
        <div className={unsupported ? 'mt-5' : 'mt-6 border-t pt-5'}>
          <Button type="button" variant={unsupported ? 'default' : 'outline'} size="lg" className="h-11 w-full" disabled={busy || (!found && host !== state.gateway)} onClick={() => (already ? goBack() : signIn.mutate({ by: 'watch', body: { host, name, watch: true } }))}>
            {busy && by === 'watch' ? <LoaderCircle className="animate-spin" /> : <Eye aria-hidden />}{t('connect.watch')}
          </Button>
          {why && by === 'watch' ? <FieldError className="mt-2">{why}</FieldError> : <p className="mt-2 text-sm text-muted-foreground">{t('connect.watch.hint')}</p>}
          {unsupported && (
            <p className="mt-3 text-sm">
              <AskSupport className="font-medium underline underline-offset-4" model={found!.model} />
            </p>
          )}
          {!state.routers.length && <TryDemo />}
        </div>
      )}
    </section>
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
  // Android hides who is who, so a new device there shows only once the router tells.
  const watching = useWatching() !== null && APP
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
      {ask && <p className="mt-6 border-t pt-5 text-sm text-muted-foreground">{t(watching ? 'onboard.alerts.watch' : 'onboard.alerts')}</p>}
      <Button size="lg" className="mt-7 h-11 w-full" disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending && <LoaderCircle className="animate-spin" />}{t('onboard.go')}</Button>
    </Portal>
  )
}
