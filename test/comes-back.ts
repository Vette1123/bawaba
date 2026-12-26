import assert from 'node:assert/strict'
import type { Reply, RouterHttp } from '../server/drivers/http.ts'
import { RouterError, type Driver } from '../server/drivers/types.ts'

/**
 * The router answers `ended`, as it does without a session, and is gone before the new sign-in gets through. Then it is back,
 * and then it is restarted from Bawaba. Neither may leave Bawaba signed out: only the owner could undo that.
 */
export async function comesBack(driver: Driver, ended: Partial<Reply>[]) {
  const http = (driver as unknown as { http: RouterHttp }).http, send = http.request
  const left = [...ended]
  http.request = async () => {
    const r = left.shift()
    if (!r) throw new RouterError('unreachable', 'The router did not answer.')
    return { status: 200, headers: {}, text: '', raw: Buffer.from(r.text ?? ''), ...r }
  }
  await assert.rejects(driver.devices(), { code: 'unreachable' })
  assert.equal(left.length, 0)
  http.request = send
  await driver.devices()
  await driver.reboot!()
  await driver.devices()
}
