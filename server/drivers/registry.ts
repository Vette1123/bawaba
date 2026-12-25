import { fiberhome } from './fiberhome.ts'
import { RouterHttp, type Reply } from './http.ts'
import { huaweiHg } from './huawei-hg.ts'
import { huaweiOnt } from './huawei-ont.ts'
import { tplink } from './tplink.ts'
import { RouterError, type Driver } from './types.ts'
import { zte } from './zte.ts'

export interface Family {
  id: string
  /** WE models known to use this protocol, for the "supported routers" list. */
  models: string[]
  /** Model name if this landing page belongs to the family, else null. `probe` may fetch one more public path. */
  detect(landing: Reply, probe: (path: string) => Promise<Reply | null>): string | null | Promise<string | null>
  create(http: RouterHttp): Driver
}

export const families: Family[] = [huaweiOnt, zte, huaweiHg, fiberhome, tplink]

export interface Found { family: string; model: string; secure: boolean }

/** Reads only the public sign-in page. HTTPS first so the password never travels in clear when the router offers better. */
export async function identify(host: string): Promise<Found> {
  let reached = false
  for (const secure of [true, false]) {
    const http = new RouterHttp(host, { secure })
    const get = (p: string) => http.request(p, { timeoutMs: 6000 }).catch(() => null)
    const landing = await get('/')
    if (!landing) continue
    reached = true
    for (const f of families) {
      const model = await f.detect(landing, get)
      if (model) return { family: f.id, model, secure }
    }
  }
  if (!reached) throw new RouterError('unreachable', `Nothing answered at ${host}.`)
  throw new RouterError('unsupported', 'This router is not one Bawaba knows yet.')
}

export function createDriver(family: string, http: RouterHttp): Driver {
  const f = families.find((x) => x.id === family)
  if (!f) throw new RouterError('unsupported', `Unknown router family: ${family}`)
  return f.create(http)
}
