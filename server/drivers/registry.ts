import { any, guessModel } from './any.ts'
import { dlink } from './dlink.ts'
import { fiberhome } from './fiberhome.ts'
import { RouterHttp, type Reply } from './http.ts'
import { huaweiHg } from './huawei-hg.ts'
import { huaweiLte } from './huawei-lte.ts'
import { huaweiOnt } from './huawei-ont.ts'
import { tenda } from './tenda.ts'
import { tplinkWeb } from './tplink-web.ts'
import { tplink } from './tplink.ts'
import { RouterError, type Driver } from './types.ts'
import { zteMf } from './zte-mf.ts'
import { zte } from './zte.ts'

export interface Family {
  id: string
  /** Models known to use this protocol, for the "supported routers" list. */
  models: string[]
  /** Model name if this landing page belongs to the family, else null. `probe` may fetch one more public path. */
  detect(landing: Reply, probe: (path: string) => Promise<Reply | null>): string | null | Promise<string | null>
  create(http: RouterHttp): Driver
}

export const families: Family[] = [huaweiOnt, zte, huaweiHg, fiberhome, huaweiLte, zteMf, tplink, tplinkWeb, tenda, dlink]

export interface Found { family: string; model: string; secure: boolean }

/**
 * Reads only the public sign-in page. HTTPS first so the password never travels in clear when the router offers better.
 * A router no driver knows is family `any`: it can be used without signing in.
 */
export async function identify(host: string): Promise<Found> {
  let other: Found | undefined
  for (const secure of [true, false]) {
    const http = new RouterHttp(host, { secure })
    const get = (p: string) => http.request(p, { timeoutMs: 6000 }).catch(() => null)
    const landing = await get('/')
    if (!landing) continue
    for (const f of families) {
      const model = await f.detect(landing, get)
      if (model) return { family: f.id, model, secure }
    }
    const before: string | undefined = other?.model
    other = { family: any.id, model: guessModel(landing) || before || 'Router', secure }
  }
  if (!other) throw new RouterError('unreachable', `Nothing answered at ${host}.`)
  return other
}

export function createDriver(family: string, http: RouterHttp): Driver {
  const f = [...families, any].find((x) => x.id === family)
  if (!f) throw new RouterError('unsupported', `Unknown router family: ${family}`)
  return f.create(http)
}
