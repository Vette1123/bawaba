/** What the screens ask of the phone when they run inside the Android app. That build brings its own file in place of this one. */
import type { Phone } from './api.ts'

type Answer = { ok?: unknown; error?: { code?: string; message?: string; detail?: Record<string, unknown> } }
const outside = async (): Promise<never> => { throw new Error('Only the Android app can do this.') }

export const ask: (method: string, path: string, body?: unknown) => Promise<Answer> = outside
export const allow: (what: 'alerts' | 'network' | 'location') => Promise<Phone> = outside
export const settings: (what: string) => Promise<void> = outside
export const start: () => Promise<void> = outside
