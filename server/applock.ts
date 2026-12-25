import { execFile } from 'node:child_process'
import { setting } from './db.ts'
import { RouterError } from './drivers/types.ts'

/** Touch ID (or the Mac password) through macOS itself: true only when the system says so. */
function authenticate(reason: string): Promise<boolean> {
  const script = `ObjC.import('LocalAuthentication');ObjC.import('Foundation');
    function run(a){var c=$.LAContext.alloc.init,done=false,ok=false;
      c.evaluatePolicyLocalizedReasonReply(2,$(a[0]),function(s,e){ok=s;done=true});
      while(!done)$.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
      return ok?'yes':'no'}`
  return new Promise((r) => execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, reason], { timeout: 60_000 }, (e, out) => r(!e && out.trim() === 'yes')))
}

const IDLE_MS = 5 * 60_000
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
    if (!(await authenticate('open Bawaba'))) throw new RouterError('invalid', 'Not unlocked.')
    unlocked = true
    seen = Date.now()
    return { ok: true }
  },
  async enable(on: boolean) {
    if (!(await authenticate(on ? 'turn on the app lock' : 'turn off the app lock'))) throw new RouterError('invalid', 'Not confirmed, so nothing changed.')
    setting.set('appLock', on)
    unlocked = true
    seen = Date.now()
    return { ok: true }
  },
}
