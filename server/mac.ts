import { aiAccess, callAi } from './ai.ts'
import { api as shared } from './api.ts'
import { bad, bool, int, text, validIps } from './calls.ts'
import { logEvent, setting } from './db.ts'
import { RouterError } from './drivers/types.ts'
import { nativeKey } from './native.ts'
import { newCode, phoneState, setPhone, unpair, type Caller } from './phone.ts'
import { addPush, dropPush, pushKey, sendPush } from './push.ts'
import { session } from './session.ts'
import { openAtLogin, opensAtLogin } from './startup.ts'
import { macDns, setMacDns } from './tools/mac-dns.ts'

/** The whole API of the Mac: what every Bawaba does, plus paired phones, web alerts, AI apps and the Mac's own settings. */
export const api: typeof shared = {
  ...shared,
  'GET /state': async (a, who: Caller) => {
    const s = (await shared['GET /state']!(a, who)) as { settings?: object }
    return s.settings ? { ...s, nativeKey: who.phone ? '' : nativeKey, settings: { ...s.settings, ai: aiAccess(), atLogin: opensAtLogin() } } : s
  },
  'POST /settings': (a, who) => {
    if ((a.atLogin !== undefined || a.ai !== undefined) && who.phone) throw new RouterError('invalid', 'This is changed on the Mac.')
    if (a.ai !== undefined) setting.set('ai', ['off', 'read', 'full'].includes(a.ai as string) ? a.ai : bad('Unknown AI access level.'))
    if (a.atLogin !== undefined) openAtLogin(bool(a.atLogin, 'atLogin'))
    return shared['POST /settings']!(a, who)
  },
  // This Mac's own DNS, so a phone does not get to change it.
  'GET /mac-dns': () => macDns(),
  'POST /mac-dns': async (a, who) => {
    if (who.phone) throw new RouterError('invalid', 'The DNS of the Mac is changed on the Mac.')
    const ips = Array.isArray(a.ips) && !a.ips.length ? [] : validIps(a.ips), was = await macDns(), now = await setMacDns(ips)
    // The old servers stay in the log, for an owner who had typed their own.
    logEvent(session.router?.id ?? null, 'mac_dns', { dns: ips.join(', ') || null, was: was?.servers.join(', ') || null })
    return now
  },

  // phones
  'GET /phone': () => phoneState(),
  'POST /phone': (a) => { setPhone(bool(a.on, 'on')); return phoneState() },
  'POST /phone/code': () => newCode(),
  'POST /phone/forget': (a, who) => { unpair(who.phone ?? int(a.id, 'Phone', 1, 1e9)); return { ok: true } },
  'GET /push/key': () => ({ key: pushKey() }),
  'POST /push': (a, who) => {
    const s = (a.sub ?? {}) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
    if (!/^https:\/\/[a-z0-9.-]+\.(googleapis\.com|apple\.com|mozilla\.com|windows\.com)\//i.test(s.endpoint ?? '')) bad('Unknown alert service.')
    addPush(who.phone ?? null, { endpoint: text(s.endpoint, 'Address', 2000), keys: { p256dh: text(s.keys?.p256dh, 'Key', 200), auth: text(s.keys?.auth, 'Key', 100) } })
    return { ok: true }
  },
  'POST /push/off': (a) => { dropPush(text(a.endpoint, 'Address', 2000)); return { ok: true } },
  'POST /push/test': () => sendPush({ title: 'Bawaba', body: '👋', url: '#/home', tag: 'test' }).then(() => ({ ok: true })),

  // AI apps
  'POST /ai': (a) => callAi(text(a.tool, 'Tool', 60), a.args),
}
/** A phone can do everything but decide who else gets in, or work the lock of the Mac. */
export const MAC_ONLY = new Set(['GET /phone', 'POST /phone', 'POST /phone/code', 'POST /settings/app-lock', 'POST /unlock', 'POST /lock', 'POST /trust'])
