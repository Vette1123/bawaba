import type * as z from 'zod/v4'
import { say } from '../web/src/lib/say.ts'
import { block, extraTime, kick, pause, setAllowance, setDoor, setPriority } from './access.ts'
import { AI_TOOLS, type AiToolName } from './ai-tools.ts'
import { apply, benchmarkDns, checkup, history, lastReport, undo } from './assistant.ts'
import { call } from './calls.ts'
import { db, logEvent, setting } from './db.ts'
import type { Finding } from './diagnose.ts'
import type { RouterHttp } from './drivers/http.ts'
import { RouterError } from './drivers/types.ts'
import { healthHistory } from './health.ts'
import { loadLogin } from './keychain.ts'
import { redact, redactPage } from './redact.ts'
import { session } from './session.ts'
import { dnsWorks, lookup, median } from './tools/dns.ts'
import { findMtu, ping, publicIp, quickCheck, traceroute, wifiScan, wifiSignal } from './tools/net.ts'
import { speedTest } from './tools/speed.ts'

export type AiAccess = 'off' | 'read' | 'full'
export const aiAccess = () => setting.get<AiAccess>('ai', 'off')

const refuse = (m: string): never => { throw new RouterError('rejected', m) }
const host = (v: unknown) => (typeof v === 'string' && /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i.test(v) ? v : refuse('This test needs a host: a site name or an IP.'))
const finding = (f: Finding) => ({ key: f.key, level: f.level, area: f.area, title: say('en', `f.${f.id}`, f.data), detail: say('en', `f.${f.id}.body`, f.data), canApply: !!f.action, ...(f.action ? { impact: f.action.impact } : {}) })

function status() {
  const s = session.snapshot ?? refuse('Bawaba is still reading the router. Try again in a few seconds.')
  const h = healthHistory(24)
  const nets = (h.points as { net: number | null }[]).flatMap((p) => (p.net === null ? [] : [p.net]))
  const { mac: _mac, ...info } = s.info ?? { model: s.router.model, vendor: '' }
  return {
    readAt: new Date(s.at).toISOString(), router: { host: s.router.host, ...info }, supports: s.capabilities, line: s.line, wan: s.wan, error: s.error,
    devicesOnline: s.devices.filter((d) => d.online).length, typicalResponseMs: nets.length ? Math.round(median(nets) ?? 0) : null, outages24h: h.outages, aiAccess: aiAccess(),
  }
}

const tests: Record<string, (h: unknown) => Promise<unknown>> = {
  where_is_the_problem: () => quickCheck(session.need().router.host),
  ping: (h) => ping(host(h), 10), traceroute: (h) => traceroute(host(h)), dns_lookup: (h) => lookup(host(h)),
  dns_benchmark: () => benchmarkDns(), wifi_signal: () => wifiSignal(), wifi_scan: () => wifiScan(), largest_packet: () => findMtu(), public_ip: () => publicIp(), speed: () => speedTest(() => {}),
}

const past: Record<string, (days: number) => unknown> = {
  events: (d) => (db.prepare('SELECT at, kind, data FROM events WHERE at > ? ORDER BY id DESC LIMIT 200').all(Date.now() - d * 86_400_000) as { at: number; kind: string; data: string }[]).map((e) => ({ at: new Date(e.at).toISOString(), kind: e.kind, ...JSON.parse(e.data) })),
  line_quality: (d) => healthHistory(d * 24),
  speed_tests: () => (db.prepare("SELECT data FROM runs WHERE kind = 'speed' ORDER BY id DESC LIMIT 30").all() as { data: string }[]).map((r) => JSON.parse(r.data)),
  changes: () => history(session.need().router.id),
  usage: (d) => db.prepare("SELECT hour * 3600000 AS at, rx, tx FROM usage WHERE router = ? AND mac = '' AND hour > ? ORDER BY hour").all(session.need().router.id, Math.floor(Date.now() / 3_600_000) - d * 24),
}

async function readPage(path: string) {
  // Only document types: on these routers every change goes through a .cgi or a POST.
  if (!/^\/?[\w/.-]+\.(asp|html?|js|lua|json|xml)$/i.test(path) || path.includes('..')) refuse('Only the router’s own .asp, .html, .js, .lua, .json or .xml pages can be read.')
  const { driver, router } = session.need()
  const http = (driver as unknown as { http?: RouterHttp }).http ?? refuse('This router does not allow it.')
  const r = await http.request(path.startsWith('/') ? path : `/${path}`)
  const login = await loadLogin(router.id)
  const wifi = driver.wifi ? await driver.wifi().catch(() => []) : []
  return redactPage(r.text, [login?.password, ...wifi.map((w) => w.password)].filter((x): x is string => !!x)).slice(0, 60_000)
}

type Input<N extends AiToolName> = z.infer<Extract<(typeof AI_TOOLS)[number], { name: N }>['input']>
const run: { [N in AiToolName]: (a: Input<N>) => unknown } = {
  network_status: status,
  list_devices: () => (session.snapshot?.devices ?? []).map(({ rxBytes: _r, txBytes: _t, firstSeen, lastSeen, ...d }) => ({ ...d, firstSeen: new Date(firstSeen).toISOString(), lastSeen: lastSeen ? new Date(lastSeen).toISOString() : null })),
  run_checkup: async () => { const r = await checkup(); return { score: r.score, findings: r.findings.map(finding) } },
  diagnose: (a) => tests[a.test]!(a.host),
  get_settings: (a) => call(a.what, {}, 'ai'),
  get_history: (a) => past[a.what]!(a.days),
  apply_recommendation: (a) => apply(a.key, 'ai'),
  undo_change: async (a) => { await undo(a.id); return { ok: true } },
  set_dns: async (a) => {
    const ips = a.servers
    if (!ips.length) return call('setLan', { dnsAuto: true }, 'ai')
    if (!(await dnsWorks(ips))) refuse('That DNS is not answering, so nothing was changed.')
    return call('setLan', { dnsAuto: false, dns: ips }, 'ai')
  },
  set_wifi: (a) => { const { id, ...patch } = a; return call('setWifi', { id, patch }, 'ai') },
  set_device_internet: async (a) => { await (a.state === 'pause' ? pause(a.mac, a.minutes ?? 60) : a.state === 'kick' ? kick(a.mac) : block(a.mac, a.state === 'block')); return { ok: true } },
  set_device_limit: (a) => call('setLimit', { mac: a.mac, ...(a.downMbps ? { downMbps: a.downMbps } : {}), ...(a.upMbps ? { upMbps: a.upMbps } : {}) }, 'ai'),
  set_device_time: async (a) => { if (a.minutesPerDay !== undefined) await setAllowance(a.mac, a.minutesPerDay); if (a.extraToday) extraTime(a.mac, a.extraToday); return { ok: true } },
  prioritize_device: async (a) => { await setPriority(a.mac, a.othersMbps, a.minutes); return { ok: true } },
  set_door: async (a) => { await setDoor(a.mode); return { ok: true } },
  change_setting: (a) => call(a.method, a.args, 'ai'),
  restart_router: () => call('reboot', {}, 'ai'),
  read_router_page: (a) => readPage(a.path),
}

/** Every AI request passes here: access level, argument check, masking, and a line in the log for each change. */
export async function callAi(name: string, args: unknown) {
  const access = aiAccess()
  if (access === 'off') refuse('AI access is off. The user can turn it on in Bawaba settings, under “Claude and other AI apps”.')
  const tool = AI_TOOLS.find((t) => t.name === name) ?? refuse(`There is no tool called ${name}.`)
  if (tool.access === 'full' && access !== 'full') refuse('AI access is “Look only”. The user can choose “Look and change” in Bawaba settings.')
  const input = tool.input.safeParse(args ?? {})
  if (!input.success) throw new RouterError('invalid', input.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  if (tool.access === 'full') logEvent(session.router?.id ?? null, 'ai', { tool: tool.name })
  return redact(await (run[tool.name] as (a: unknown) => unknown)(input.data))
}

/** A summary to paste into any chat: no names, addresses, MACs or passwords. */
export function shareReport() {
  const s = session.snapshot ?? refuse('Sign in to the router first.')
  const l = s.line
  const r = lastReport()
  const h = healthHistory(24)
  const nets = (h.points as { net: number | null }[]).flatMap((p) => (p.net === null ? [] : [p.net]))
  const online = s.devices.filter((d) => d.online)
  const count = (b: string) => online.filter((d) => d.band === b).length
  return [
    'My home network, measured by Bawaba. Please help me find what is wrong and what to change.', '',
    `Router: ${s.router.model}${s.info?.uptimeSec ? `, up ${Math.floor(s.info.uptimeSec / 86_400)} days` : ''}${s.info?.memPct !== undefined ? `, memory ${s.info.memPct}%` : ''}`,
    l?.downKbps && `Line: ${l.mode ?? l.kind}, sync ${(l.downKbps / 1000).toFixed(1)} down / ${((l.upKbps ?? 0) / 1000).toFixed(1)} up Mbps`,
    l?.snrDownDb !== undefined && `Noise margin ${l.snrDownDb} dB, attenuation ${l.attenuationDownDb ?? '?'} dB, CRC errors ${l.crcDown ?? '?'}`,
    l?.rxPowerDbm !== undefined && `Fiber signal ${l.rxPowerDbm} dBm`,
    `Last 24 hours: ${nets.length ? `${Math.round(median(nets) ?? 0)} ms typical response` : 'no readings yet'}, ${h.outages.length} outages`,
    `Devices online: ${online.length} (${count('5')} on 5 GHz, ${count('2.4')} on 2.4 GHz, ${count('lan')} by cable)`,
    r && `Health ${r.score} of 100, checked ${new Date(r.at).toISOString()}`,
    ...(r?.findings ?? []).map((f) => f.area === 'devices' ? `- [${f.level}] ${f.data.count} new devices` : `- [${f.level}] ${say('en', `f.${f.id}`, { ...f.data, ...(f.data.ssid ? { ssid: `the ${f.data.band ?? ''} GHz Wi-Fi` } : {}) })}. ${say('en', `f.${f.id}.body`, f.data)}`),
    ...(r?.dns ?? []).filter((d) => d.score !== null).slice(0, 6).map((d) => `- DNS ${d.name}: ${Math.round(d.score!)} ms`),
  ].filter(Boolean).join('\n')
}
