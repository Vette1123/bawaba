import { isp as line, type Isp } from '../web/src/lib/say.ts'
import { setting } from './db.ts'
import { Resolver } from './os.ts'
import { publicIp } from './tools/net.ts'

/** Which company runs each Egyptian network, by its registered number. */
const NETWORKS: Record<string, Isp> = { 8452: 'we', 24835: 'vodafone', 36935: 'vodafone', 24863: 'orange', 37069: 'orange', 36992: 'etisalat' }

/** Only the first three parts of the address are looked up, which is enough to know the company and never the home. */
export const originQuery = (ip: string) => `0.${ip.split('.').slice(0, 3).reverse().join('.')}.origin.asn.cymru.com`
export const ispOf = (txt: string): Isp | null => NETWORKS[txt.split('|')[0]!.trim().split(' ')[0]!] ?? null

let next = 0
/** The company behind this line, for advice that names it. Known answers show at once and refresh twice a day. */
export function provider(): Isp | null {
  line.id = setting.get<Isp | null>('isp', null)
  if (performance.now() >= next) {
    next = performance.now() + 12 * 3_600_000
    void (async () => {
      const ip = (await publicIp())?.ip
      if (!ip || !/^\d+(\.\d+){3}$/.test(ip)) { next = performance.now() + 600_000; return }
      const dns = new Resolver({ timeout: 3000, tries: 2 })
      setting.set('isp', ispOf((await dns.resolveTxt(originQuery(ip)))[0]!.join('')))
    })().catch(() => { next = performance.now() + 600_000 })
  }
  return line.id
}
/** Another network can mean another company. */
export const forgetProvider = () => { next = 0 }
