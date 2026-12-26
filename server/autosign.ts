import { setting } from './db.ts'
import { RouterError } from './drivers/types.ts'
import { hasLogin } from './keychain.ts'
import { certain, gatewayIp, hardwarePin, placeOf } from './os.ts'
import { otherEntry, refused, savedRouters, session } from './session.ts'

export interface AutoStatus { id: string; trying: boolean; code?: string }

/** Signs in by itself to the saved router this Mac is on: when Bawaba starts, and when the Mac joins another network. */
export function autoSignIn(on: {
  /** The router this Mac goes through right now, and its hardware address: two homes can both use 192.168.1.1. */
  here: () => Promise<{ ip: string | null; mac: string | null; place?: string | null }>
  saved: () => { id: string; host: string; mac?: string | null; family?: string }[]
  /** Who is signed in, and whether that router stopped answering. */
  current: () => { id: string; gone: boolean } | null
  /** The owner pressed "Sign out" and wants to stay out, or is signing in right now. */
  signedOut: () => boolean
  signIn: (id: string) => Promise<unknown>
  now?: () => number
}) {
  const now = on.now ?? (() => performance.now())
  let place: string | null = null, next = 0, busy = false, status: AutoStatus | null = null
  return {
    status: () => status,
    /** Still finding out which router this is. The first screen can already say so. */
    looking: () => busy && !status && !on.current() && !on.signedOut(),
    async tick(): Promise<void> {
      if (busy) return
      busy = true
      try {
        const { ip, mac, place: spot = mac } = await on.here()
        const at = ip && spot ? `${ip} ${spot}` : null
        const cur = on.current()
        const mine = cur && on.saved().find((r) => r.id === cur.id)
        // Another home, another router, the same address.
        const swapped = !!(mine?.mac && mac && mine.host === ip && mine.mac !== mac)
        if (cur && !cur.gone && !swapped) { place = at ?? place; status = null; return }
        if (on.signedOut()) { status = null; return }
        const moved = at !== null && at !== place
        // A router that restarts is still the owner's choice. Only another network moves Bawaba on.
        if (!moved && (cur || now() < next)) return
        // A router known by its hardware address is only itself. The others are checked when signing in.
        // The entry with a password goes before the one from watching, whichever was used last.
        const local = on.saved().filter((r) => r.host === ip && (!r.mac || r.mac === mac)).sort((a, b) => Number(b.mac === mac) - Number(a.mac === mac) || Number(a.family === 'any') - Number(b.family === 'any'))[0]
        // With a VPN on, the way out is not the router, so the last one used is still worth a try. A known address with other hardware is another home.
        const r = local ?? (cur || on.saved().some((x) => x.host === ip) ? undefined : on.saved()[0])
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
          // `unsure` waits for the owner's word: the password is here, and this router does not say which one it is.
          status = !local ? null : detail?.unsure ? { id: r.id, trying: false, code: 'unsure' } : detail?.noLogin ? null : { id: r.id, trying: false, code: code ?? 'unreachable' }
        }
      } finally {
        busy = false
      }
    },
  }
}

export const auto = autoSignIn({
  here: async () => {
    const ip = await gatewayIp()
    return { ip, mac: (ip && (await hardwarePin(ip))?.slice(4)) || null, place: ip && (await placeOf(ip)) }
  },
  saved: savedRouters,
  current: () => session.router && { id: session.router.id, gone: ['unreachable', 'elsewhere', 'unsure'].includes(session.snapshot?.error?.code ?? '') },
  signedOut: () => session.signedOut || session.connecting,
  signIn: async (id) => {
    const all = savedRouters(), r = all.find((x) => x.id === id), other = r && r.family !== 'any' ? otherEntry(all, r) : undefined
    try {
      try {
        if (!(await certain(r, setting.get(`always:${id}`, false)))) throw new RouterError('cert_changed', 'This may be another router at the same address.', { noLogin: true, unsure: !refused(id) && (await hasLogin(id)) })
        await session.connectSaved(id)
      } catch (e) {
        // Its password was not kept, was refused, or waits for the owner's word. Then it is watched, if that is how they left it.
        if (!other || !(e as RouterError).detail?.noLogin) throw e
        await session.connectSaved(other.id)
      }
      console.log('Signed in to the router.')
    } catch (e) {
      console.log(`Not signed in: ${(e as Error).message}`)
      throw e
    }
  },
})
