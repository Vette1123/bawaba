import { setting } from './db.ts'
import { RouterError } from './drivers/types.ts'
import { authenticate } from './os.ts'

const IDLE_MS = 5 * 60_000
/** A phone without a screen lock cannot tell who holds it. Taking that lock off needed its code, so nobody is shut out of Bawaba by it. */
const owner = (reason: string) => authenticate(reason).catch((e) => {
  if (e instanceof RouterError && e.code === 'needs_lock' && setting.get('appLock', false)) return true
  throw e
})
let unlocked = !setting.get('appLock', false)
let seen = Date.now()
export const appLock = {
  /** Every request refreshes the timer, so an open tab in use stays unlocked. */
  touch() { seen = Date.now() },
  get locked() {
    if (!setting.get('appLock', false)) return false
    if (unlocked && Date.now() - seen > IDLE_MS) unlocked = false
    return !unlocked
  },
  lock() { unlocked = false; return { ok: true } },
  async unlock() {
    if (!(await owner('open Bawaba'))) throw new RouterError('invalid', 'Not unlocked.')
    unlocked = true
    seen = Date.now()
    return { ok: true }
  },
  async enable(on: boolean) {
    if (!(await owner(on ? 'turn on the app lock' : 'turn off the app lock'))) throw new RouterError('invalid', 'Not confirmed, so nothing changed.')
    setting.set('appLock', on)
    unlocked = true
    seen = Date.now()
    return { ok: true }
  },
}
