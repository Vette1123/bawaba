import { useSyncExternalStore } from 'react'
import { DEMO, get, post } from './api.ts'

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
/** `failed` on a phone means it does not trust the Mac's certificate yet. */
interface Pwa { prompt: InstallEvent | null; worker: 'pending' | 'ready' | 'failed'; update: boolean; alerts: boolean }
let state: Pwa = { prompt: null, worker: 'pending', update: false, alerts: false }
const subs = new Set<() => void>()
const set = (p: Partial<Pwa>) => { state = { ...state, ...p }; for (const s of subs) s() }
export const usePwa = () => useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, () => state)

export const installed = () => matchMedia('(display-mode: standalone)').matches || !!(navigator as { standalone?: boolean }).standalone
/** iPadOS calls itself a Mac; the touch screen gives it away. */
export const IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
/** Opened from a phone, not on the Mac itself. */
export const AWAY = !DEMO && !['localhost', '127.0.0.1'].includes(location.hostname)
export const phoneName = () => (IOS ? (/ipad/i.test(navigator.userAgent) || navigator.platform === 'MacIntel' ? 'iPad' : 'iPhone') : /android/i.test(navigator.userAgent) ? 'Android' : 'Phone')

export function startPwa() {
  // Chrome offers this once, early, and only once.
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); set({ prompt: e as InstallEvent }) })
  addEventListener('appinstalled', () => set({ prompt: null }))
  // The demo has no router behind it, so a phone must not install it as if it were the app.
  if (DEMO || !import.meta.env.PROD || !('serviceWorker' in navigator)) return set({ worker: 'failed' })
  const had = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    // Usually this page already is the new build. Only one that stayed open is behind.
    const mine = document.querySelector('script[type=module][src]')?.getAttribute('src')
    if (had && mine && !(await fetch(import.meta.env.BASE_URL, { cache: 'no-store' }).then((r) => r.text(), () => mine)).includes(mine)) set({ update: true })
  })
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then(async (reg) => {
    set({ worker: 'ready', alerts: !!(await reg.pushManager?.getSubscription()) })
    // An installed app can stay open for days: look for a new build each time it comes back to the front.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void reg.update().catch(() => {}) })
  }, () => set({ worker: 'failed' }))
}

export async function install() {
  const e = state.prompt
  if (!e) return
  await e.prompt()
  await e.userChoice
  set({ prompt: null })
}

export async function setAlerts(on: boolean) {
  const { pushManager } = await navigator.serviceWorker.ready
  if (!on) {
    const sub = await pushManager.getSubscription()
    if (sub) { await post('/push/off', { endpoint: sub.endpoint }); await sub.unsubscribe() }
    return set({ alerts: false })
  }
  if ((await Notification.requestPermission()) !== 'granted') throw Object.assign(new Error(), { code: 'alerts_denied' })
  const { key } = await get<{ key: string }>('/push/key')
  const sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  await post('/push', { sub: sub.toJSON() })
  set({ alerts: true })
  await post('/push/test')
}
