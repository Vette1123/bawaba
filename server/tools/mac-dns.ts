import { execFile } from 'node:child_process'
import { RouterError } from '../drivers/types.ts'
import { dnsWorks } from './dns.ts'

/** DNS for this Mac alone, for a router whose DNS cannot be changed. macOS keeps it per network service. */
export type Run = (cmd: string, args: string[]) => Promise<{ code: number; out: string }>
const real: Run = (cmd, args) => new Promise((r) => execFile(cmd, args, { timeout: 8000, env: { ...process.env, LC_ALL: 'C' } }, (e, out) => r({ code: e ? 1 : 0, out: out ?? '' })))
const NET = '/usr/sbin/networksetup'

/** `networksetup -listnetworkserviceorder` names the service on one line and its device on the next. */
export const serviceFor = (out: string, device: string) => out.match(new RegExp(`^\\(\\d+\\) (.+)\\n\\(Hardware Port: .*, Device: ${device}\\)`, 'm'))?.[1] ?? null

export async function macDns(run = real): Promise<{ service: string; servers: string[] } | null> {
  const device = (await run('/sbin/route', ['-n', 'get', 'default'])).out.match(/interface: (\w+)/)?.[1]
  const service = device && serviceFor((await run(NET, ['-listnetworkserviceorder'])).out, device)
  if (!service) return null
  return { service, servers: (await run(NET, ['-getdnsservers', service])).out.split('\n').filter((l) => /^[\da-f.:]+$/i.test(l)) }
}

/** An empty list goes back to whatever the router hands out. */
export async function setMacDns(ips: string[], run = real, works = dnsWorks) {
  const now = await macDns(run)
  if (!now) throw new RouterError('unsupported', 'Bawaba could not tell which connection this Mac is using.')
  if (ips.length && !(await works(ips))) throw new RouterError('rejected', 'That DNS is not answering, so nothing was changed.')
  const { code } = await run(NET, ['-setdnsservers', now.service, ...(ips.length ? ips : ['Empty'])])
  const after = await macDns(run)
  if (code || after?.servers.join() !== ips.join()) throw new RouterError('rejected', 'macOS did not accept the change. It may need an administrator account.')
  await run('/usr/bin/dscacheutil', ['-flushcache'])
  return after
}
