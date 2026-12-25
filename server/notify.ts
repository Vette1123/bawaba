import { execFile } from 'node:child_process'
import { generateVAPIDKeys, sendNotification, type PushSubscription, type WebPushError } from 'web-push'
import { say, type Lang, type Params } from '../web/src/lib/say.ts'
import { db, setting } from './db.ts'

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

export async function sendPush(payload: { title: string; body: string; url: string; tag: string }) {
  const subs = (db.prepare('SELECT sub FROM pushes').all() as { sub: string }[]).map((r) => JSON.parse(r.sub) as PushSubscription)
  await Promise.all(subs.map((s) => sendNotification(s, JSON.stringify(payload), {
    vapidDetails: { subject: 'https://github.com/Vette1123/bawaba', ...vapid() }, TTL: 3600, urgency: 'high', timeout: 10_000,
  }).catch((e: WebPushError) => {
    // The phone removed the app or took the permission back.
    if (e.statusCode === 404 || e.statusCode === 410) dropPush(s.endpoint)
    else console.error('push failed:', e.statusCode ?? e.message)
  })))
}

/** Tells the owner on this Mac and on every phone that asked for alerts, in the language of the app. `key` is a `push.*` line in dict.ts. */
export function notify(key: string, params: Params = {}, page = 'home') {
  if (!setting.get('notifications', true)) return
  const lang = setting.get<Lang>('lang', 'en')
  const title = say(lang, 'push.title'), body = say(lang, `push.${key}`, params)
  // argv, not string building: device names come from strangers' phones.
  execFile('/usr/bin/osascript', ['-e', 'on run a', '-e', 'display notification (item 2 of a) with title (item 1 of a)', '-e', 'end run', title, body], { timeout: 5000 }, () => {})
  void sendPush({ title, body, url: `#/${page}`, tag: `${key}:${params.name ?? ''}` })
}
