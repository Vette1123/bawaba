import { lazy, Suspense, useEffect } from 'react'
import { toast } from 'sonner'
import { Failure, Loading } from './components/bits.tsx'
import { Safe } from './components/safe.tsx'
import { Shell } from './components/shell.tsx'
import { APK, APP, DEMO, me, useGet, useLive, useStream, refresh, type AppState } from './lib/api.ts'
import { useI18n } from './lib/i18n.tsx'
import { usePwa } from './lib/pwa.ts'
import { useRoute } from './lib/route.ts'
import { isp } from './lib/say.ts'
import { Assistant } from './pages/assistant.tsx'
import { Connect, Locked, Onboarding, Pair, Reach } from './pages/connect.tsx'
import { Devices } from './pages/devices.tsx'
import { Dns } from './pages/dns.tsx'
import { Guide } from './pages/guide.tsx'
import { Home } from './pages/home.tsx'
import { Log } from './pages/log.tsx'
import { Mini } from './pages/mini.tsx'
import { Router } from './pages/router.tsx'
import { Settings } from './pages/settings.tsx'
import { Sim } from './pages/sim.tsx'
import { Wifi } from './pages/wifi.tsx'

// These two draw charts, a third of all the code. The first screen does not wait for it, and it is there before anyone taps.
const tools = () => import('./pages/tools.tsx'), usage = () => import('./pages/usage.tsx')
const Tools = lazy(() => tools().then((m) => ({ default: m.Tools })))
const UsagePage = lazy(() => usage().then((m) => ({ default: m.UsagePage })))

const VIEWS = { home: Home, assistant: Assistant, devices: Devices, dns: Dns, wifi: Wifi, sim: Sim, usage: UsagePage, tools: Tools, router: Router, log: Log, settings: Settings, guide: Guide }

const TITLE = document.title

export function App() {
  const { t } = useI18n()
  const route = useRoute()
  const state = useGet<AppState>('/state', { every: DEMO ? undefined : 20_000 })
  const s = state.data
  me.mac = s?.phone?.mac ?? null
  isp.id = s?.settings?.isp ?? null
  const { update } = usePwa()
  useEffect(() => { if (update) toast(t('app.update'), { duration: Infinity, action: { label: t('app.update.go'), onClick: () => location.reload() } }) }, [update, t])
  const phone = useLive('phone'), fresh = useLive('fresh')
  const inside = !!s && !s.locked && !!s.active
  useEffect(() => { if (fresh && inside && s?.settings.onboarded) toast(t('here.new'), { id: 'fresh', duration: 12_000, action: { label: t('here.new.get'), onClick: () => { location.href = APK } } }) }, [fresh, inside, s?.settings.onboarded, t])
  useStream(inside)
  useEffect(() => { if (inside) { const id = setTimeout(() => { void tools(); void usage() }, 1_500); return () => clearTimeout(id) } }, [inside])
  const snap = useLive('snapshot')
  // A reading means Bawaba is in, so the first page does not wait for its next look.
  const early = !!snap && !!s && !s.active
  useEffect(() => { if (early) void refresh('/state') }, [early])

  useEffect(() => {
    // The public demo keeps the page's own title, which is what search engines show.
    document.title = route === 'mini' ? t('mini.title') : inside && route !== 'home' && route !== 'connect' ? `${t(`nav.${route}`)} · Bawaba` : DEMO ? TITLE : 'Bawaba'
    scrollTo(0, 0)
  }, [route, inside, t])

  if (state.error?.code === 'unpaired') return <Pair />
  if (state.error && !s) return <main className="mx-auto max-w-xl px-6 pt-32"><Failure error={state.error} retry={() => void state.refetch()} /></main>
  if (!s || (APP && !DEMO && !phone)) return null
  if (s.locked) return <Locked />
  if (phone && !(phone.network && (phone.wifi || s.active))) return <Reach phone={phone} />
  if (!s.active || route === 'connect') return <Connect state={s} />
  if (!s.settings.onboarded) return <Onboarding state={s} />
  if (route === 'mini') return <Mini />
  const View = VIEWS[route]
  return <Shell state={s} snapshot={snap ?? null} route={route}><Safe key={route}><Suspense fallback={<Loading rows={8} />}><View state={s} snapshot={snap ?? null} /></Suspense></Safe></Shell>
}
