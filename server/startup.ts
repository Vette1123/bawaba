import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { dataDir } from './db.ts'

/** Opens Bawaba when the owner signs in to the Mac: a small file macOS reads at sign-in. Nothing else on the Mac changes. */
export const AGENT = join(homedir(), 'Library/LaunchAgents/app.bawaba.plist')
const xml = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

export function agentFile(node: string, root: string, env: Record<string, string | undefined> = {}) {
  const s = (v: string) => `<string>${xml(v)}</string>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${s('app.bawaba')}
  <key>ProgramArguments</key><array>${s(node)}${s(join(root, 'server/main.ts'))}</array>
  <key>WorkingDirectory</key>${s(root)}
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => (v ? `<key>${k}</key>${s(v)}` : '')).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key>${s(join(dataDir, 'startup.log'))}
  <key>StandardErrorPath</key>${s(join(dataDir, 'startup.log'))}
</dict></plist>
`
}

const wanted = () => agentFile(process.execPath, join(import.meta.dirname, '..'), { PORT: process.env.PORT, BAWABA_DATA: process.env.BAWABA_DATA })
/** A file from a folder or a Node that has since moved would start nothing, so it does not count. */
export const opensAtLogin = () => existsSync(AGENT) && readFileSync(AGENT, 'utf8') === wanted()
/** macOS reads the file at the next sign-in, so the copy that is running now is left alone. */
export function openAtLogin(on: boolean) {
  if (!on) return rmSync(AGENT, { force: true })
  mkdirSync(dirname(AGENT), { recursive: true })
  writeFileSync(AGENT, wanted(), { mode: 0o644 })
}
