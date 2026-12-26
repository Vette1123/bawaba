import { cn } from 'cn'
import { Check, ChevronsUpDown, ExternalLink, Fingerprint, KeyRound, LoaderCircle, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { Confirm, CopyButton, Notice, useAct } from '@/components/bits'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { post, refresh, useGet, useLive, type ApiError, type AppState } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import type { Key } from '@/lib/dict'
import { AWAY } from '@/lib/pwa'
import { askPassword, go, openDetail } from '@/lib/route'

export type Saved = AppState['routers'][number]
export const routerName = (r: { name: string | null; model: string }) => r.name ?? r.model

/** Moves Bawaba to another saved router. For one that does not say which it is, the sign-in page first asks whether it is theirs. */
export function useSwitch() {
  const { t } = useI18n()
  return useAct(async (r: Saved) => {
    try { await post('/connect-saved', { id: r.id }) } catch (e) {
      if ((e as ApiError).code !== 'unsure') throw e
      askPassword(r.id)
      return 'asked'
    }
    await refresh('/')
  }, (r, asked) => {
    if (asked) return
    return r.family === 'any' ? t('e.watching') : t('routers.now', { name: routerName(r) })
  })
}

/** In use without its password, whether Bawaba has that password or not. */
export const isWatched = (r: Saved) => r.family === 'any' || !!r.watching

/** The router in use. None while Bawaba waits for the owner to say whether the Wi-Fi this phone just joined is theirs. */
export function useActive(state: AppState) {
  return useLive('snapshot')?.error?.code === 'unsure' ? null : state.active
}

/** Only watched: `password` when typing it would change that, `unsupported` when Bawaba cannot sign in to this model. */
export function useWatching() {
  const { data: s } = useGet<AppState>('/state')
  const r = s?.routers.find((x) => x.id === s.active)
  return !r || !isWatched(r) ? null : r.unsupported ? 'unsupported' : 'password'
}

/** From watching to signed in: one tap with the saved password, otherwise the place to type it. */
export function useEnter() {
  const { t } = useI18n()
  const { data: s } = useGet<AppState>('/state')
  const r = s?.routers.find((x) => x.id === s.active), saved = !!r && r.family !== 'any' && r.saved && !r.refused
  const move = useSwitch()
  return {
    saved, label: t(saved ? 'connect.go' : 'rt.watch.sign'), busy: move.isPending,
    icon: move.isPending ? <LoaderCircle className="animate-spin" aria-hidden /> : <KeyRound aria-hidden />,
    // A saved password the router no longer takes: on to the place where the new one goes.
    go: () => (saved ? move.mutate(r, { onError: (e) => { if ((e as ApiError).code === 'bad_credentials') void refresh('/state').then(() => askPassword()) } }) : askPassword()),
  }
}

export function AskSupport({ model, ...rest }: { model?: string } & ComponentProps<'a'>) {
  const { t } = useI18n()
  const { data: s } = useGet<AppState>('/state')
  const known = model ?? s?.routers.find((x) => x.id === s.active)?.model ?? 'Router'
  return <a target="_blank" rel="noreferrer" href={`https://github.com/Vette1123/bawaba/issues/new?title=${encodeURIComponent(`Router support: ${known === 'Router' ? '(model)' : known}`)}`} {...rest}>{t('connect.ask')}</a>
}

/** Where a page has less to offer because Bawaba only watches: what the password brings, and the way to type it. */
export function NeedsPassword({ what }: { what: 'wifi' | 'dev' | 'rt' }) {
  const { t } = useI18n()
  const watching = useWatching(), enter = useEnter()
  if (watching === 'unsupported' && what === 'rt') return <Notice title={t('rt.unsupported')} action={<Button variant="outline" className="h-11 px-4 lg:h-9" asChild><AskSupport /></Button>}>{t('rt.unsupported.hint')}</Notice>
  if (watching !== 'password') return null
  const [title, hint] = ({ wifi: ['wifi.locked', 'wifi.locked.hint'], dev: ['dev.locked', 'dev.locked.hint'], rt: ['rt.watch', 'rt.watch.hint'] } satisfies Record<string, [Key, Key]>)[what]
  return <Notice title={t(title!)} action={<Button className="h-11 px-4 lg:h-9" disabled={enter.busy} onClick={enter.go}>{enter.icon}{enter.label}</Button>}>{t(hint!)}</Notice>
}

/** The router in use, and one tap to any other. `onGo` closes the sheet it was opened from. */
export function RouterSwitcher({ state, onGo, children, className }: { state: AppState; onGo?: () => void; children: ReactNode; className?: string }) {
  const { t } = useI18n()
  const watching = useWatching() === 'password', enter = useEnter()
  const move = useSwitch(), active = useActive(state)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn('group flex w-full min-w-0 items-center gap-3 rounded-sm text-start', className)} disabled={move.isPending}>
        <span className="min-w-0 flex-1">{children}</span>
        {move.isPending ? <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden /> : <ChevronsUpDown className="size-4 shrink-0 opacity-60 group-hover:opacity-100" aria-hidden />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>{t('routers.title')}</DropdownMenuLabel>
        {state.routers.map((r) => (
          <DropdownMenuItem key={r.id} className="min-h-11 gap-3" onSelect={() => { if (r.id !== active) move.mutate(r, { onSuccess: onGo }) }}>
            <Check className={r.id === active ? '' : 'invisible'} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate rtl:text-right" dir="auto">{routerName(r)}{r.id === active && <span className="sr-only"> ({t(isWatched(r) ? 'routers.using' : 'routers.active')})</span>}</span>
              <span className="block truncate text-xs text-muted-foreground">{r.here && (active || r.id !== state.active) ? t('routers.here') : <span className="ltr">{r.host}</span>}</span>
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {watching && <DropdownMenuItem className="min-h-11 gap-3" disabled={enter.busy} onSelect={() => { enter.go(); onGo?.() }}>{enter.icon}{enter.label}</DropdownMenuItem>}
        <DropdownMenuItem className="min-h-11 gap-3" onSelect={() => { openDetail('connect', 'new'); onGo?.() }}><Plus aria-hidden />{t('routers.add')}</DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-3" onSelect={() => { go('settings'); onGo?.() }}><Pencil aria-hidden />{t('routers.manage')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Rename({ router, onClose }: { router: Saved; onClose: () => void }) {
  const { t } = useI18n()
  const [name, setName] = useState(router.name ?? '')
  const save = useAct(async () => { await post('/router/rename', { id: router.id, name }); await refresh('/state'); onClose() }, t('saved.here'))
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent>
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }} className="flex flex-col gap-5">
          <DialogHeader><DialogTitle>{t('routers.rename')}</DialogTitle><DialogDescription>{t('connect.name.hint')}</DialogDescription></DialogHeader>
          <Field>
            <FieldLabel htmlFor="router-name">{t('connect.name')}</FieldLabel>
            <Input id="router-name" dir="auto" maxLength={40} autoComplete="off" placeholder={router.model} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <DialogFooter><Button type="submit" disabled={save.isPending}>{t('save')}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The saved login of one router, for its own admin page. macOS asks for Touch ID first, and nothing stays once this closes. */
function Login({ router, onClose }: { router: Saved; onClose: () => void }) {
  const { t } = useI18n()
  const show = useAct(() => post<{ username: string; password: string }>('/router/login', { id: router.id }))
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent>
        <DialogHeader><DialogTitle className="break-words">{t('routers.login', { name: routerName(router) })}</DialogTitle><DialogDescription>{t('routers.login.hint')}</DialogDescription></DialogHeader>
        {show.data ? (
          <div className="flex flex-col gap-4">
            {([['connect.username', show.data.username], ['connect.password', show.data.password]] as const).map(([label, value]) => (
              <Field key={label}>
                <FieldLabel htmlFor={label}>{t(label)}</FieldLabel>
                <div className="flex items-center gap-2">
                  <Input id={label} readOnly dir="ltr" className="min-w-0 font-mono" value={value} onFocus={(e) => e.target.select()} />
                  <CopyButton text={value} />
                </div>
              </Field>
            ))}
            <Button asChild variant="outline"><a href={`http://${router.host}`} target="_blank" rel="noreferrer"><ExternalLink aria-hidden />{t('routers.page')}</a></Button>
            {!router.here && <FieldDescription>{t('error.elsewhere', { name: routerName(router) })}</FieldDescription>}
          </div>
        ) : (
          <Button size="lg" className="h-11" autoFocus disabled={show.isPending} onClick={() => show.mutate()}>
            {show.isPending ? <LoaderCircle className="animate-spin" aria-hidden /> : <Fingerprint aria-hidden />}{t(show.isPending ? 'routers.touch' : 'routers.reveal')}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Every saved router with all that can be done to it. */
export function RouterList({ state, lost }: { state: AppState; lost: boolean }) {
  const { t, ago } = useI18n()
  const move = useSwitch(), active = useActive(state)
  const [open, setOpen] = useState<{ what: 'rename' | 'login' | 'forget'; router: Saved } | null>(null)
  const close = () => setOpen(null)
  const forget = useAct(async (id: string) => { await post('/forget', { id }); await refresh('/state') })
  const ask = useAct(async (id: string) => { await post('/router/always', { id, on: false }); await refresh('/state') }, t('saved.here'))
  return (
    <>
      <ul className="divide-y border-y">
        {state.routers.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span dir="auto" className="min-w-0 font-medium [overflow-wrap:anywhere]">{routerName(r)}</span>
                {r.id === active ? <Badge variant="secondary">{t(isWatched(r) ? 'routers.using' : 'routers.active')}</Badge> : r.here && r.id !== state.active && <Badge variant="outline">{t('routers.here')}</Badge>}
              </p>
              <p className="text-sm text-muted-foreground">
                <span className="ltr">{r.name ? `${r.model} · ${r.host}` : r.host}</span> · {t(r.family === 'any' ? 'routers.watch' : r.refused ? 'routers.refused' : r.saved ? 'routers.saved' : 'routers.unsaved')} · {ago(r.last_used)}
              </p>
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-1">
              {r.here && (r.family === 'any' || (r.watching && (!r.saved || r.refused))) && !r.unsupported && <Button variant="outline" size="sm" onClick={() => askPassword(r.id)}>{t('connect.go')}</Button>}
              {(r.id !== active || r.watching) && r.saved && !r.refused && r.family !== 'any' && <Button variant="outline" size="sm" disabled={move.isPending} onClick={() => move.mutate(r)}>{t('connect.go')}</Button>}
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={t('routers.more', { name: routerName(r) })}><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="min-h-10" onSelect={() => setOpen({ what: 'rename', router: r })}><Pencil aria-hidden />{t('routers.rename')}</DropdownMenuItem>
                  {r.always && <DropdownMenuItem className="min-h-10" onSelect={() => ask.mutate(r.id)}><KeyRound aria-hidden />{t('routers.ask')}</DropdownMenuItem>}
                  {!AWAY && r.saved && r.family !== 'any' && <DropdownMenuItem className="min-h-10" onSelect={() => setOpen({ what: 'login', router: r })}><Fingerprint aria-hidden />{t('routers.reveal')}</DropdownMenuItem>}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="min-h-10" variant="destructive" onSelect={() => setOpen({ what: 'forget', router: r })}><Trash2 aria-hidden />{t('set.forget')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </li>
        ))}
      </ul>
      {open?.what === 'rename' && <Rename router={open.router} onClose={close} />}
      {open?.what === 'login' && <Login router={open.router} onClose={close} />}
      <Confirm
        destructive open={open?.what === 'forget'} onOpenChange={(o) => { if (!o) close() }} title={t('set.forget.title', { name: open ? routerName(open.router) : '' })}
        body={t(open?.router.id === state.active && !lost ? 'set.forget.body' : 'set.forget.body.lost')} action={t('set.forget')} onConfirm={() => { if (open) forget.mutate(open.router.id) }}
      />
    </>
  )
}
