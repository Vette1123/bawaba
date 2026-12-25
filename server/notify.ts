import { say, type Lang, type Params } from '../web/src/lib/say.ts'
import { setting } from './db.ts'
import { showAlert, type Alert } from './os.ts'

/** Other ways to reach the owner, beside this machine's own alert. */
export const alsoTell = new Set<(a: Alert) => void>()

/** Tells the owner on this Mac and on every phone that asked for alerts, in the language of the app. `key` is a `push.*` line in dict.ts. */
export function notify(key: string, params: Params = {}, page = 'home') {
  if (!setting.get('notifications', true)) return
  const lang = setting.get<Lang>('lang', 'en')
  const title = say(lang, 'push.title'), body = say(lang, `push.${key}`, params)
  const alert = { title, body, url: `#/${page}`, tag: `${key}:${params.name ?? ''}` }
  showAlert(alert)
  for (const tell of alsoTell) tell(alert)
}
