import { useSyncExternalStore } from 'react'

export const PAGES = ['home', 'assistant', 'devices', 'dns', 'wifi', 'usage', 'tools', 'router', 'log', 'settings', 'guide'] as const
export type Page = (typeof PAGES)[number]
type Route = Page | 'mini'

const read = (): Route => {
  const p = location.hash.replace(/^#\/?/, '') as Route
  return p === 'mini' || PAGES.includes(p as Page) ? p : 'home'
}
const listen = (cb: () => void) => {
  addEventListener('hashchange', cb)
  return () => removeEventListener('hashchange', cb)
}
export const useRoute = () => useSyncExternalStore(listen, read)
export const href = (p: Route) => `#/${p}`
export const go = (p: Route) => { location.hash = href(p) }
