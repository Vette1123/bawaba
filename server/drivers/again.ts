import { RouterError, type Credentials } from './types.ts'

/**
 * Signs in again after the router ended the session. A driver's login() forgets the password before it tries, so it is
 * given back here unless the router refused it. Without that, one unanswered try leaves Bawaba signed out for good; and a
 * refused password sent again by every reading would lock the router. Someone else's session is left alone for two minutes.
 */
export class SignInAgain {
  #busyAt = 0

  async run(creds: Credentials, login: (c: Credentials) => Promise<void>, keep: (c: Credentials) => void) {
    const since = Date.now() - this.#busyAt
    if (since >= 0 && since < 120_000) throw new RouterError('session_busy', 'Someone else is signed in to the router. Bawaba will try again shortly.')
    try {
      await login({ ...creds, known: true })
    } catch (e) {
      const code = (e as RouterError).code
      if (code === 'session_busy') this.#busyAt = Date.now()
      if (code !== 'bad_credentials' && code !== 'locked') keep(creds)
      throw e
    }
  }
}
