import { existsSync } from 'node:fs'
import { Config } from '@remotion/cli/config'

Config.setEntryPoint('./src/index.ts')
Config.setVideoImageFormat('png')
Config.setConcurrency(Number(process.env.REMOTION_CONCURRENCY ?? 4))
Config.setDelayRenderTimeoutInMilliseconds(60_000)
// Use the Chrome that is already installed instead of downloading another one.
const chrome = [process.env.REMOTION_BROWSER, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && existsSync(p))
if (chrome) Config.setBrowserExecutable(chrome)
