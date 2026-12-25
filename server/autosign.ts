import { leave } from './access.ts'
import type { RouterError } from './drivers/types.ts'
import { gatewayIp, placeOf } from './os.ts'
import { savedRouters, session } from './session.ts'

export interface AutoStatus { id: string; trying: boolean; code?: string }

/** Signs in by itself to the saved router this Mac is on: when Bawaba starts, and when the Mac joins another network. */
export function autoSignIn(on: {
  /** The router this Mac goes through right now, and its hardware address: two homes can both use 192.168.1.1. */
  here: () => Promise<{ ip: string | null; mac: string | null }>
  saved: () => { id: string; host: string }[]
  /** Who is signed in, and whether that router stopped answering. */
  current: () => { id: string; gone: boolean } | null
  /** The owner pressed "Sign out" and wants to stay out. */
  signedOut: () => boolean
  signIn: (id: string) => Promise<unknown>
  now?: () => number
}) {
  const now = on.now ?? (() => performance.now())
  let place: string | null = null, next = 0, busy = false, status: AutoStatus | null = null
  return {
    status: () => status,
    async tick(): Promise<void> {
      if (busy) return
      busy = true
      try {
        const { ip, mac } = await on.here()
        const at = ip && mac ? `${ip} ${mac}` : null
        const cur = on.current()
        if (cur && !cur.gone) { place = at ?? place; status = null; return }
        if (on.signedOut()) { status = null; return }
        const moved = at !== null && at !== place
        // A router that restarts is still the owner's choice. Only another network moves Bawaba on.
        if (!moved && (cur || now() < next)) return
        const local = on.saved().find((r) => r.host === ip)
        // With a VPN on, the way out is not the router, so the last one used is still worth a try.
        const r = local ?? (cur ? undefined : on.saved()[0])
        if (!r || r.id === cur?.id) return
        place = at ?? place
        status = local ? { id: r.id, trying: true } : null
        try {
          await on.signIn(r.id)
          status = null
          next = 0
        } catch (e) {
          const { code, detail } = e as RouterError
          // Someone else is signed in, or the router is still starting. Anything else waits for the owner, or for another network.
          next = ['unreachable', 'session_busy'].includes(code) ? now() + 120_000 : Infinity
          status = local && !detail?.noLogin ? { id: r.id, trying: false, code: code ?? 'unreachable' } : null
        }
      } finally {
        busy = false
      }
    },
  }
}

export const auto = autoSignIn({
  here: async () => { const ip = await gatewayIp(); return { ip, mac: ip && (await placeOf(ip)) } },
  saved: savedRouters,
  current: () => session.router && { id: session.router.id, gone: session.snapshot?.error?.code === 'unreachable' },
  signedOut: () => session.signedOut,
  signIn: (id) => leave(() => session.connectSaved(id)).then(
    () => console.log('Signed in to the router.'),
    (e: Error) => { console.log(`Not signed in: ${e.message}`); throw e },
  ),
})
