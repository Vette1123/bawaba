import { Activity, BookOpen, House, Menu, MonitorSmartphone, ScrollText, Settings2, Signal, SlidersHorizontal, Sparkles, Waypoints, Wifi, Wrench, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { cn } from 'cn'
import { contact } from '@/components/bits'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { APK, APP, DEMO, PLAY, useGet, useLive, type AppState, type AssistantState, type Snapshot } from '@/lib/api'
import type { Key } from '@/lib/dict'
import { useI18n } from '@/lib/i18n'
import { AWAY } from '@/lib/pwa'
import { href, type Page } from '@/lib/route'
import { Mark } from './mark.tsx'
import { RouterSwitcher, useEnter, useWatching } from './routers.tsx'

export interface ViewProps { state: AppState; snapshot: Snapshot | null }

/** `?demo&bare` hides the demo notice, for README pictures and the film. */
const BARE = new URLSearchParams(location.search).has('bare')

/** The phone header has room for three words. */
const SHORT: Partial<Record<Key, Key>> = { 'home.router_busy': 'home.router_busy.short', 'home.router_error': 'home.router_error.short' }
/** Within reach of a thumb. The rest is behind More. */
const TABS: [Page, LucideIcon][] = [['home', House], ['devices', MonitorSmartphone], ['assistant', Sparkles], ['wifi', Wifi]]
const NAV: [Page, LucideIcon][][] = [
  [['home', House], ['assistant', Sparkles], ['devices', MonitorSmartphone], ['dns', Waypoints], ['wifi', Wifi], ['sim', Signal], ['usage', Activity], ['tools', Wrench]],
  [['router', SlidersHorizontal], ['log', ScrollText], ['guide', BookOpen], ['settings', Settings2]],
]

type Counted = 'assistant' | 'devices'
function useCounts(snapshot: Snapshot | null): Partial<Record<Page, number>> {
  const assistant = useGet<AssistantState>('/assistant')
  return {
    assistant: assistant.data?.report?.findings.filter((f) => f.level !== 'good').length,
    devices: snapshot?.devices.filter((d) => d.isNew && (d.online || d.blockedBy.includes('door'))).length,
  }
}

/** A bare number next to "Devices" reads like a total, so it says what it counts to a screen reader and on hover. */
function Count({ page, n, className }: { page: Page; n: number | undefined; className: string }) {
  const { t } = useI18n()
  if (!n) return null
  const says = t(`nav.count.${page as Counted}`, { n })
  return <span title={says} className={cn('rounded-sm bg-door-brass text-center font-semibold text-door', className)}><span aria-hidden>{n}</span><span className="sr-only">{says}</span></span>
}

function Nav({ route, snapshot, onGo }: { route: Page; snapshot: Snapshot | null; onGo?: () => void }) {
  const { t } = useI18n()
  const counts = useCounts(snapshot)
  return (
    <nav className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4">
      {NAV.map((group, i) => (
        <ul key={i} className={cn('flex flex-col gap-0.5', i === 1 && 'border-t border-door-line pt-5')}>
          {group.filter(([page]) => page !== 'sim' || snapshot?.line?.kind === 'cellular' || snapshot?.capabilities.includes('mobile')).map(([page, Icon]) => (
            <li key={page}>
              <a
                href={href(page)} onClick={onGo} aria-current={route === page ? 'page' : undefined}
                className={cn('flex h-9 items-center gap-3 rounded-md px-3 transition-colors duration-150', route === page ? 'bg-door-active font-medium text-door-foreground [&_svg]:text-door-brass' : 'text-door-muted hover:bg-door-active/60 hover:text-door-foreground')}
              >
                <Icon className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{t(`nav.${page}`)}</span>
                <Count page={page} n={counts[page]} className="min-w-5 px-1.5 text-xs leading-5" />
              </a>
            </li>
          ))}
        </ul>
      ))}
    </nav>
  )
}

function Tabs({ state, route, snapshot }: ViewProps & { route: Page }) {
  const { t } = useI18n()
  const counts = useCounts(snapshot)
  const [open, setOpen] = useState(false)
  const tab = (on: boolean) => cn('relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 px-1 text-xs transition-[color,scale] duration-150 active:scale-95', on ? 'font-medium text-door-foreground [&_svg]:text-door-brass' : 'text-door-muted')
  const lintel = <span className="absolute inset-x-4 top-0 h-0.5 bg-door-brass" aria-hidden />
  const more = !TABS.some(([p]) => p === route)
  return (
    <nav aria-label={t('nav.main')} data-slot="tabs-bar" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-door-line bg-door px-[env(safe-area-inset-left)] pb-[env(safe-area-inset-bottom)] select-none [--ring:var(--door-brass)] lg:hidden">
      {TABS.map(([page, Icon]) => (
        <a key={page} href={href(page)} aria-current={route === page ? 'page' : undefined} className={tab(route === page)} onClick={() => { if (route === page) scrollTo({ top: 0, behavior: 'smooth' }) }}>
          {route === page && lintel}
          <span className="relative"><Icon className="size-5" /><Count page={page} n={counts[page]} className="absolute -end-2.5 -top-1.5 min-w-4 px-1 text-[0.65rem] leading-4" /></span>
          <span className="max-w-full truncate">{t(`nav.${page}`)}</span>
        </a>
      ))}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger className={tab(more)}>{more && lintel}<Menu className="size-5" /><span className="max-w-full truncate">{t('nav.more')}</span></SheetTrigger>
        <SheetContent side="bottom" className="gap-0 rounded-t-xl border-door-line bg-door p-0 pb-[env(safe-area-inset-bottom)] text-door-foreground [--ring:var(--door-brass)] data-[side=bottom]:max-h-[88dvh]" aria-describedby={undefined}>
          <SheetTitle className="px-6 pt-5 text-door-foreground">{t('nav.more')}</SheetTitle>
          <Nav route={route} snapshot={snapshot} onGo={() => setOpen(false)} />
          <RouterLine state={state} snapshot={snapshot} onGo={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </nav>
  )
}

const Brand = () => {
  const { lang } = useI18n()
  return (
    <a href={href('home')} className="flex items-center gap-3 rounded-sm">
      <Mark className="size-7 text-door-brass" />
      <span className="text-lg font-semibold">{lang === 'ar' ? 'بوابة' : 'Bawaba'}</span>
    </a>
  )
}

function RouterLine({ state, snapshot, onGo }: { state: AppState; snapshot: Snapshot | null; onGo?: () => void }) {
  const { t, ago } = useI18n()
  const [, tick] = useState(0)
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(id) }, [])
  if (!snapshot) return null
  return (
    <div className="border-t border-door-line px-6 py-3 text-sm">
      <RouterSwitcher state={state} onGo={onGo}>
        <span dir="auto" className="block truncate font-medium rtl:text-right" title={snapshot.router.name ?? snapshot.router.model}>{snapshot.router.name ?? snapshot.router.model}</span>
        <span className={cn('block', snapshot.error ? 'text-door-brass' : 'text-door-muted')}>{snapshot.error ? t(contact(snapshot.error)) : t('app.updated', { time: ago(snapshot.at) })}</span>
      </RouterSwitcher>
    </div>
  )
}

export function Shell({ state, snapshot, route, children }: ViewProps & { route: Page; children: ReactNode }) {
  const { t, lang } = useI18n()
  const watching = useWatching() === 'password', enter = useEnter()
  const online = useLive('online'), site = lang === 'ar' ? '/ar/' : '/'
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col bg-door [--ring:var(--door-brass)] text-door-foreground lg:flex">
        <div className="px-6 pt-6 pb-4"><Brand /></div>
        <div className="mx-6 h-1 border-y border-door-brass/45" />
        <Nav route={route} snapshot={snapshot} />
        <RouterLine state={state} snapshot={snapshot} />
      </aside>
      <header className="sticky top-0 z-20 flex min-h-[calc(3.25rem+env(safe-area-inset-top))] items-center justify-between gap-4 bg-door px-[max(1rem,env(safe-area-inset-left))] pt-[env(safe-area-inset-top)] text-door-foreground [--ring:var(--door-brass)] lg:hidden">
        <Brand />
        {snapshot && (
          <RouterSwitcher state={state} className="min-h-11 w-auto gap-1.5">
            <span dir="auto" className={cn('block truncate text-sm', snapshot.error ? 'text-door-brass' : 'text-door-muted')}>{snapshot.error ? t(SHORT[contact(snapshot.error)] ?? contact(snapshot.error)) : snapshot.router.name ?? snapshot.router.model}</span>
          </RouterSwitcher>
        )}
      </header>
      <div className="min-w-0">
        {DEMO && APP && !BARE && (
          <p className="flex flex-wrap items-center justify-center gap-x-3 border-b bg-brass-soft px-4 py-2 text-center text-sm">
            {t('app.demo')}. <a className="-my-2 inline-flex min-h-11 items-center font-medium underline" href="./">{t('app.demo.leave')}</a>
          </p>
        )}
        {DEMO && !APP && !BARE && (
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 border-b bg-brass-soft px-4 py-2 text-center text-sm">
            <p>{t('app.demo')}. <a className="-my-2 inline-flex min-h-11 items-center font-medium underline" href={site}>{t('app.site')}</a></p>
            <div className="flex flex-wrap justify-center gap-2">
              {/* The download starts, then the page with the install steps opens under it. */}
              <Button asChild className="h-11 px-4 lg:h-9"><a href={APK} onClick={() => setTimeout(() => { location.href = `${site}${lang === 'ar' ? '#على-موبايل-أندرويد' : '#on-an-android-phone'}` }, 400)}>{t('app.get')}</a></Button>
              <Button asChild variant="outline" className="h-11 px-4 lg:h-9"><a href={PLAY}>{t('app.play')}</a></Button>
            </div>
          </div>
        )}
        {online === false && <p role="alert" className="bg-destructive/12 px-4 py-2 text-center text-sm">{t(AWAY ? 'app.unreachable' : 'app.offline')}</p>}
        {watching && !['router', 'wifi', 'settings', 'guide', 'log'].includes(route) && (
          <div className="border-b bg-secondary text-sm">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 px-[max(1rem,env(safe-area-inset-left))] py-1.5 sm:px-8">
              <p>{t(enter.saved ? 'app.watching.saved' : 'app.watching')}</p>
              <Button variant="ghost" className="-me-2.5 h-11 lg:h-9" disabled={enter.busy} onClick={enter.go}>{enter.icon}{enter.label}</Button>
            </div>
          </div>
        )}
        <main className="mx-auto max-w-6xl px-[max(1rem,env(safe-area-inset-left))] pt-6 pb-[calc(env(safe-area-inset-bottom)+6.5rem)] sm:px-8 lg:pt-10 lg:pb-20">{children}</main>
      </div>
      <Tabs state={state} route={route} snapshot={snapshot} />
    </div>
  )
}
