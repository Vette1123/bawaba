import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bestDns, currentDns, diagnose, healthScore, mayApply, type Autopilot, type Context, type Finding } from '../server/diagnose.ts'
import type { DnsKind, DnsResult } from '../server/tools/dns.ts'

import { blocks, FILTERS, suits, type DnsFilter } from '../server/dns-filters.ts'
import { PRESETS } from '../server/tools/dns.ts'

const res = (id: string, kind: DnsKind, score: number | null, lossPct = 0): DnsResult =>
  ({ id, name: id, kind, ips: [`${id}-ip`], cachedMs: score, uncachedMs: score, connectMs: score, lossPct, score })
const lan = (ip?: string) => ({ routerIp: '192.168.1.1', subnet: '255.255.255.0', dhcpEnabled: true, rangeStart: '', rangeEnd: '', dnsAuto: !ip, dns: ip ? [ip] : [] })
const ctx = (extra: Partial<Context> = {}): Context =>
  ({ dnsFilters: [], capabilities: ['setLan', 'setWifi', 'reboot', 'setToggle'], snapshot: { devices: [] }, ...extra })
const ids = (c: Context) => diagnose(c).map((f) => f.id)
const find = (c: Context, id: string) => diagnose(c).find((f) => f.id === id)

const all = [res('router', 'isp', 90), res('cf', 'fast', 40), res('quad9', 'secure', 60), res('cloudflare-family', 'family', 70), res('adguard', 'adblock', 80), res('adguard-family', 'family', 95), res('dead', 'fast', null)]

test('the fastest DNS that does everything asked wins, and it never drops something nobody asked to lose', () => {
  const pick = (...want: DnsFilter[]) => bestDns(all, want)?.id
  assert.deepEqual([pick(), pick('malware'), pick('adult'), pick('ads')], ['cf', 'quad9', 'cloudflare-family', 'adguard'])
  assert.deepEqual([pick('malware', 'adult'), pick('malware', 'ads'), pick('adult', 'ads'), pick('malware', 'adult', 'ads')], ['cloudflare-family', 'adguard', 'adguard-family', 'adguard-family'])
  assert.equal(bestDns([res('dead', 'fast', null)], []), undefined)
})

test('every choice of filters has at least two services to race, and every filter service is listed', () => {
  for (let i = 0; i < 1 << FILTERS.length; i++) {
    const want = FILTERS.filter((_, b) => i & (1 << b))
    assert.ok(PRESETS.filter((p) => suits(p.id, want)).length >= 2, want.join('+') || 'none')
  }
  assert.deepEqual(PRESETS.filter((p) => ['secure', 'family', 'adblock'].includes(p.kind) !== blocks(p.id).length > 0), [])
})

test('currentDns is the router relay unless a server was set by hand', () => {
  assert.equal(currentDns({ dns: all })?.id, 'router')
  assert.equal(currentDns({ dns: all, lan: lan() })?.id, 'router')
  assert.equal(currentDns({ dns: all, lan: lan('quad9-ip') })?.id, 'quad9')
  assert.equal(currentDns({ dns: all, lan: lan('1.2.3.4') }), undefined)
})

test('a small DNS gap does not switch; a big one does', () => {
  const at = (mine: number) => ids(ctx({ dns: [res('router', 'isp', mine), res('cf', 'fast', 100)] }))
  assert.deepEqual(at(109), ['dns_good'])
  assert.deepEqual(at(117), ['dns_good'])
  assert.deepEqual(at(120), ['dns_faster'])
  const f = find(ctx({ dns: all }), 'dns_faster')!
  assert.equal(f.key, 'dns_faster:cf')
  assert.deepEqual(f.action, { method: 'setLan', args: { dnsAuto: false, dns: ['cf-ip'] }, impact: 'none' })
  assert.equal(find(ctx({ dns: all, capabilities: [] }), 'dns_faster')!.action, undefined)
})

test('dns_goal and dns_failing', () => {
  const goal = find(ctx({ dns: all, dnsFilters: ['adult'] }), 'dns_goal')!
  assert.equal(goal.key, 'dns_goal:adult')
  assert.deepEqual(goal.action!.args, { dnsAuto: false, dns: ['cloudflare-family-ip'] })
  for (const bad of [res('router', 'isp', null, 100), res('router', 'isp', 30, 20)]) {
    const f = find(ctx({ dns: [bad, res('cf', 'fast', 40)] }), 'dns_failing')!
    assert.equal(f.level, 'urgent')
  }
})

test('with nothing ticked, a filtering DNS already in use is left alone unless another is clearly faster', () => {
  const family = res('cloudflare-family', 'family', 40)
  const ids = (ms: number) => diagnose(ctx({ lan: lan('cloudflare-family-ip'), dns: [family, res('cf', 'fast', ms)] })).filter((f) => f.area === 'dns').map((f) => f.id)
  assert.deepEqual([ids(38), ids(12)], [['dns_good'], ['dns_faster']])
})

test('intercepted DNS is reported even with no usable server', () => {
  assert.deepEqual(ids(ctx({ dns: [res('router', 'isp', null)], dnsIntercepted: true })), ['dns_intercepted'])
})

const wifi = { id: '1', band: '2.4' as const, ssid: 'home', enabled: true, channel: 1, security: 'WPA2', password: 'a-long-passphrase' }
const near = (channel: number, rssi: number) => ({ channel, band: '2.4' as const, widthMhz: 20, rssi })

test('the channel only moves when the gap is big enough', () => {
  const at = (rssi: number) => ids(ctx({ wifi: [wifi], neighbors: [near(1, rssi)] }))
  assert.deepEqual(at(-71), ['wifi_channel_good'])
  assert.deepEqual(at(-70), ['wifi_channel'])
  assert.deepEqual(find(ctx({ wifi: [wifi], neighbors: [near(1, -40)] }), 'wifi_channel')!.action, { method: 'setWifi', args: { id: '1', patch: { channel: 6 } }, impact: 'wifi' })
})

test('WPS, weak passwords and open networks', () => {
  assert.deepEqual(find(ctx({ wifi: [{ ...wifi, wps: true }] }), 'wps_on')!.action!.args, { id: '1', patch: { wps: false } })
  for (const password of ['short', '01001234567']) assert.deepEqual(ids(ctx({ wifi: [{ ...wifi, password }] })), ['wifi_weak_password'])
  assert.deepEqual(ids(ctx({ wifi: [wifi] })), [])
  assert.deepEqual(ids(ctx({ wifi: [{ ...wifi, security: 'None' }] })), ['wifi_open'])
  assert.deepEqual(ids(ctx({ wifi: [{ ...wifi, security: 'WPA' }] })), ['wifi_old_security'])
  assert.deepEqual(ids(ctx({ wifi: [{ ...wifi, enabled: false, wps: true }] })), [])
})

test('a noisy DSL line', () => {
  const line = (snrDownDb: number) => ids(ctx({ snapshot: { devices: [], line: { kind: 'dsl', up: true, snrDownDb } } }))
  assert.deepEqual(line(5.9), ['line_noise'])
  assert.deepEqual(line(6), ['line_good'])
})

test('healthScore weighs levels and stops at zero', () => {
  const f = (level: Finding['level']) => ({ level }) as Finding
  assert.equal(healthScore([f('urgent'), f('fix'), f('tip'), f('good')]), 57)
  assert.equal(healthScore(Array(5).fill(f('urgent'))), 0)
})

const auto: Autopilot = { on: true, dns: true, wifi: true, security: true, restart: true, quietStart: 2, quietEnd: 5 }
const finding = (area: Finding['area'], impact: 'none' | 'wifi' | 'offline' = 'none', level: Finding['level'] = 'fix', method = 'x'): Finding =>
  ({ id: 'i', key: 'k', area, level, data: {}, action: { method, args: {}, impact } })
const hour = (h: number) => new Date(2026, 0, 1, h, 30)

test('mayApply respects the off switch, category switches and level', () => {
  assert.equal(mayApply(finding('dns'), auto, hour(12)), true)
  assert.equal(mayApply(finding('dns'), { ...auto, on: false }, hour(12)), false)
  for (const area of ['dns', 'wifi', 'security'] as const) assert.equal(mayApply(finding(area), { ...auto, [area]: false }, hour(12)), false)
  assert.equal(mayApply(finding('dns', 'none', 'good'), auto, hour(12)), false)
  assert.equal(mayApply({ ...finding('dns'), action: undefined }, auto, hour(12)), false)
  assert.equal(mayApply(finding('security', 'none', 'tip'), auto, hour(3)), false)
  for (const area of ['line', 'router', 'devices'] as const) assert.equal(mayApply(finding(area), auto, hour(3)), false)
})

test('disruptive actions wait for quiet hours, also across midnight', () => {
  const at = (a: Autopilot, h: number) => mayApply(finding('wifi', 'wifi'), a, hour(h))
  assert.deepEqual([1, 2, 4, 5, 12].map((h) => at(auto, h)), [false, true, true, false, false])
  const night = { ...auto, quietStart: 23, quietEnd: 6 }
  assert.deepEqual([22, 23, 0, 5, 6, 12].map((h) => at(night, h)), [false, true, true, true, false, false])
})

test('a reboot needs the restart switch and quiet hours', () => {
  const reboot = finding('router', 'offline', 'tip', 'reboot')
  assert.equal(mayApply(reboot, auto, hour(3)), true)
  assert.equal(mayApply(reboot, auto, hour(12)), false)
  assert.equal(mayApply(reboot, { ...auto, restart: false }, hour(3)), false)
})

test('a router firewall that is off is suggested, never switched on by itself', () => {
  const toggle = (value: string, options = ['off', 'low', 'high']) => ctx({ toggles: [{ id: 'firewall', value, options }] })
  const f = find(toggle('off'), 'firewall_off')!
  assert.deepEqual(f.action!.args, { id: 'firewall', value: 'low' })
  assert.equal(mayApply(f, { on: true, dns: true, wifi: true, security: true, restart: true, quietStart: 3, quietEnd: 6 }, new Date(2026, 0, 1, 4)), false)
  for (const c of [toggle('low'), toggle('off', ['off', 'Strong'])]) assert.equal(find(c, 'firewall_off'), undefined)
})

test('a new device nobody named is called by its address, not by the id that stands in for one', () => {
  const fresh = (mac: string) => find(ctx({ snapshot: { devices: [{ mac, name: '', isNew: true, online: true }] } } as unknown as Partial<Context>), 'new_devices')!.data
  assert.equal(fresh('02:00:C0:A8:01:1C')!.name, '192.168.1.28')
  assert.equal(fresh('AA:BB:CC:DD:EE:03')!.name, 'AA:BB:CC:DD:EE:03')
})
