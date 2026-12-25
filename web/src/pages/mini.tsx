import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { cn } from 'cn'
import { contact } from '@/components/bits'
import { Mark } from '@/components/mark'
import { queryClient, useCall, useGet, useLive, type Health, type WifiNetwork } from '@/lib/api'
import { lineState } from '@/lib/gate'
import { I18nProvider, useI18n } from '@/lib/i18n'
import { LiveSpeed, useToday } from './home.tsx'

/** The widget: network name, state, speeds, devices and today's usage at a glance. */
export function Mini() {
  const { t, num, bytes } = useI18n()
  const s = useLive('snapshot') ?? null
  const health = useGet<Health>('/health?hours=24', { every: 60_000 })
  const wifi = useCall<WifiNetwork[]>('wifi', !!s?.capabilities.includes('wifi'))
  const today = useToday()
  const state = health.data ? lineState(health.data) : 'starting'
  return (
    <main className="flex min-h-dvh flex-col gap-3 bg-door p-4 text-door-foreground">
      <header className="flex items-center gap-3">
        <Mark className={cn('size-6 shrink-0', state === 'down' || s?.error ? 'text-door-bad' : 'text-door-brass')} />
        <div className="min-w-0"><p className="truncate font-semibold">{wifi.data?.find((w) => w.enabled)?.ssid ?? s?.router.model ?? 'Bawaba'}</p><p className="truncate text-sm text-door-muted">{t(s?.error ? contact(s.error) : `home.${state}`)}</p></div>
      </header>
      <div className="dark text-foreground"><LiveSpeed snapshot={s} /></div>
      <p className="flex justify-between gap-4 text-sm">
        <span>{t('home.online')}: <strong>{num(s?.devices.filter((d) => d.online).length ?? 0)}</strong></span>
        {today && today.rx + today.tx > 0 && <span>{t('home.today')}: <strong>{bytes(today.rx + today.tx)}</strong></span>}
      </p>
    </main>
  )
}

interface PipApi { requestWindow(o: { width: number; height: number }): Promise<Window> }

/** Chrome can keep a small page above every other window; elsewhere the button is not shown. */
export function useFloat() {
  const pip = (window as { documentPictureInPicture?: PipApi }).documentPictureInPicture
  if (!pip) return null
  return async () => {
    const w = await pip.requestWindow({ width: 320, height: 210 })
    for (const n of document.head.querySelectorAll('style, link[rel="stylesheet"]')) w.document.head.append(n.cloneNode(true))
    w.document.documentElement.className = document.documentElement.className
    w.document.documentElement.dir = document.documentElement.dir
    w.document.body.className = 'bg-background'
    const root = createRoot(w.document.body)
    root.render(<I18nProvider><QueryClientProvider client={queryClient}><Mini /></QueryClientProvider></I18nProvider>)
    w.addEventListener('pagehide', () => root.unmount())
  }
}
