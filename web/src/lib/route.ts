import { useSyncExternalStore } from 'react'

export const PAGES = ['home', 'assistant', 'devices', 'dns', 'wifi', 'sim', 'usage', 'tools', 'router', 'log', 'settings', 'guide'] as const
export type Page = (typeof PAGES)[number]
type Route = Page | 'mini' | 'connect'

const parts = () => location.hash.replace(/^#\/?/, '').split('/')
const read = (): Route => {
  const p = parts()[0] as Route
  return p === 'mini' || p === 'connect' || PAGES.includes(p as Page) ? p : 'home'
}
const listen = (cb: () => void) => {
  addEventListener('hashchange', cb)
  return () => removeEventListener('hashchange', cb)
}
export const useRoute = () => useSyncExternalStore(listen, read, read)
export const href = (p: Route) => `#/${p}`
export const go = (p: Route) => { location.hash = href(p) }
/** What is open on top of a page, as in `#/devices/AA:BB`. In the address, so the phone's back gesture closes it. */
const detail = () => parts()[1] || null
export const useDetail = () => useSyncExternalStore(listen, detail, detail)
let pushed = false
export const openDetail = (p: Route, id: string) => { pushed = true; location.hash = `${href(p)}/${id}` }
let from: Page = 'home'
/** Off to type the password of the router in use, or of the one with this `id`. `goBack` returns to the page that asked for it. */
export const askPassword = (id?: string) => { const p = read(); if (p !== 'mini' && p !== 'connect') from = p; if (id) openDetail('connect', id); else go('connect') }
export const goBack = () => { go(from); from = 'home' }
export const closeDetail = (p: Route) => { if (pushed) history.back(); else location.replace(href(p)); pushed = false }
