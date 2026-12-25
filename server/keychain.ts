import { spawn } from 'node:child_process'
import type { Credentials } from './drivers/types.ts'

/** Router logins live in the macOS Keychain, never in our files. ponytail: macOS only; add libsecret/DPAPI if this leaves the Mac. */
const SERVICE = 'app.bawaba.router'

/** Which routers have a login here, so the list of routers needs no Keychain trip each time. */
const known = new Map<string, boolean>()

function security(args: string[], stdin?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn('/usr/bin/security', args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: 15_000 })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.on('error', reject)
    p.on('close', (code) => resolve({ code: code ?? 1, out }))
    p.stdin.end(stdin)
  })
}

export async function saveLogin(routerId: string, c: Credentials): Promise<void> {
  // Hex through stdin (`security -i`): keeps the password out of `ps` and needs no quoting.
  const secret = Buffer.from(Buffer.from(JSON.stringify(c)).toString('base64')).toString('hex')
  const { code } = await security(['-i'], `add-generic-password -U -s ${SERVICE} -a ${routerId} -l "Bawaba router login" -X ${secret}\n`)
  if (code !== 0 || !(await loadLogin(routerId))) throw new Error('The macOS Keychain refused to save the login.')
  known.set(routerId, true)
}

export async function hasLogin(routerId: string): Promise<boolean> {
  if (!known.has(routerId)) known.set(routerId, !!(await loadLogin(routerId)))
  return known.get(routerId)!
}

export async function loadLogin(routerId: string): Promise<Credentials | null> {
  const { code, out } = await security(['find-generic-password', '-s', SERVICE, '-a', routerId, '-w'])
  if (code !== 0) return null
  try {
    return JSON.parse(Buffer.from(out.trim(), 'base64').toString('utf8'))
  } catch {
    return null
  }
}

export async function forgetLogin(routerId: string): Promise<void> {
  known.set(routerId, false)
  await security(['delete-generic-password', '-s', SERVICE, '-a', routerId])
}
