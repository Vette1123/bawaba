import { say } from '../web/src/lib/say.ts'
import { lastReport } from './assistant.ts'
import { RouterError } from './drivers/types.ts'
import { healthHistory } from './health.ts'
import { session } from './session.ts'
import { median } from './tools/dns.ts'

/** A summary to paste into any chat: no names, addresses, MACs or passwords. */
export function shareReport() {
  const s = session.snapshot
  if (!s) throw new RouterError('rejected', 'Sign in to the router first.')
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
