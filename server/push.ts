import { generateVAPIDKeys, sendNotification, type PushSubscription, type WebPushError } from 'web-push'
import { db, setting } from './db.ts'
import { alsoTell } from './notify.ts'
import type { Alert } from './os.ts'

/** Alerts for paired phones that open Bawaba in a browser. */
db.exec('CREATE TABLE IF NOT EXISTS pushes (endpoint TEXT PRIMARY KEY, phone INTEGER, sub TEXT NOT NULL)')

/** Made once per install: phones only accept alerts signed with the key they subscribed to. */
function vapid() {
  const keys = setting.get<{ publicKey: string; privateKey: string } | null>('vapid', null) ?? generateVAPIDKeys()
  setting.set('vapid', keys)
  return keys
}
export const pushKey = () => vapid().publicKey

export function addPush(phone: number | null, sub: PushSubscription) {
  db.prepare('INSERT INTO pushes VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET phone = excluded.phone, sub = excluded.sub').run(sub.endpoint, phone, JSON.stringify(sub))
}
export const dropPush = (endpoint: string) => db.prepare('DELETE FROM pushes WHERE endpoint = ?').run(endpoint)

export async function sendPush(payload: Alert) {
  const subs = (db.prepare('SELECT sub FROM pushes').all() as { sub: string }[]).map((r) => JSON.parse(r.sub) as PushSubscription)
  await Promise.all(subs.map((s) => sendNotification(s, JSON.stringify(payload), {
    vapidDetails: { subject: 'https://github.com/Vette1123/bawaba', ...vapid() }, TTL: 3600, urgency: 'high', timeout: 10_000,
  }).catch((e: WebPushError) => {
    // The phone removed the app or took the permission back.
    if (e.statusCode === 404 || e.statusCode === 410) dropPush(s.endpoint)
    else console.error('push failed:', e.statusCode ?? e.message)
  })))
}
alsoTell.add((a) => void sendPush(a))
