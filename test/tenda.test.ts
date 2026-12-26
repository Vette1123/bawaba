import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, beforeEach, test } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { tenda } from '../server/drivers/tenda.ts'
import type { RouterError } from '../server/drivers/types.ts'
import { comesBack } from './comes-back.ts'

const md5 = (s: string) => createHash('md5').update(s).digest('hex')
const CREDS = { username: 'admin', password: 'right-pass' }
const PHONE = 'AA:BB:CC:00:00:01'
const PAGE = '<html><head><title>Tenda Web Master</title></head><form class="form-login wrap"><input id="login-password"></form></html>'

let session = '', logins = 0, ignore = false, rebooted = false, filter = 'black', broken = false, posts = 0
let black: { deviceId: string; devName: string }[] = []
let wifi: Record<string, string>, lan: Record<string, string>, upnp = '1'
let rules: Record<string, string>[] = []

beforeEach(() => {
  filter = 'black'; broken = false; posts = 0
  session = ''; logins = 0; ignore = false; rebooted = false; black = []; rules = []; upnp = '1'
  wifi = { wrlEn: '1', ssid: 'Home', wrlPwd: 'oldpassword', security: 'wpapsk', hideSsid: '0', wrlEn_5g: '1', ssid_5g: 'Home5', wrlPwd_5g: 'oldpassword', security_5g: 'wpapsk', hideSsid_5g: '0' }
  lan = { lanIp: '192.168.0.1', lanMask: '255.255.255.0', dhcpEn: '1', startIp: '192.168.0.100', endIp: '192.168.0.200', leaseTime: '86400', lanDnsAuto: '1', lanDns1: '', lanDns2: '' }
})

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', () => {
    const path = req.url!.split('?')[0]!
    const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()))
    const send = (b: unknown) => res.end(JSON.stringify(b))
    if (path === '/login/Auth') {
      logins++
      if (form.username !== 'admin' || form.password !== md5(CREDS.password)) return res.end('1')
      session = `${form.password}${logins}`
      return res.writeHead(302, { 'Set-Cookie': `password=${session}; path=/`, Location: '/main.html' }).end()
    }
    if (!session || req.headers.cookie !== `password=${session}`) return res.writeHead(302, { Location: '/login.html' }).end()
    const ok = () => send({ errCode: 0 })
    if (broken && req.method === 'POST') { posts++; return res.writeHead(500).end() }
    switch (path.replace('/goform/', '')) {
      case 'GetRouterStatus': return send({ deviceName: 'AC10', lanMAC: 'C8:3A:35:22:AD:32' })
      case 'GetSystemStatus': return send({ adv_firm_ver: 'V15', adv_hard_ver: 'V1', adv_run_time: 293, wanInfo: [{ adv_connect_type: '2', adv_connect_status: 3, adv_ip: '41.1.1.1', adv_dns1: '8.8.8.8', adv_dns2: '' }] })
      case 'getOnlineList': return send([{ localhostMac: '00:24:70:22:11:AD', macFilterType: filter }, { deviceId: PHONE.toLowerCase(), ip: '192.168.0.9', devName: 'phone', line: '2', black: 0 }].filter((d) => !black.some((b) => b.deviceId === d.deviceId)))
      case 'getBlackRuleList': return send(black)
      case 'setBlackRule': if (!ignore) black.push({ deviceId: form.mac!, devName: 'phone' }); return ok()
      case 'delBlackRule': black = black.filter((b) => b.deviceId !== form.mac); return ok()
      case 'WifiBasicGet': return send(wifi)
      case 'WifiBasicSet': if (!ignore) wifi = form; return ok()
      case 'AdvGetLanIp': return send(lan)
      case 'AdvSetLanip': if (!ignore) lan = form; return ok()
      case 'GetVirtualServerCfg': return send({ lanIp: lan.lanIp, virtualList: rules })
      case 'SetVirtualServerCfg':
        rules = form.list ? form.list.split('~').map((r) => { const [ip, inPort, outPort, protocol] = r.split(',') as string[]; return { ip: ip!, inPort: inPort!, outPort: outPort!, protocol: protocol! } }) : []
        return ok()
      case 'GetUpnpCfg': return send([{ upnpEn: upnp }])
      case 'SetUpnpCfg': upnp = form.upnpEn!; return ok()
      case 'SysToolReboot': rebooted = true; return ok()
      default: return res.writeHead(404).end()
    }
  })
})
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
after(() => server.close())

const driver = () => tenda.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
const code = (c: string) => (e: RouterError) => e.code === c
async function signedIn() {
  const d = driver()
  await d.login(CREDS)
  return d
}

test('detect accepts the Tenda sign-in page only', async () => {
  const reply = (text: string, headers = {}) => ({ status: 200, headers, text, raw: Buffer.from(text) })
  assert.equal(await tenda.detect(reply(PAGE), async () => null), 'Tenda router')
  assert.equal(await tenda.detect(reply('', { location: 'http://x/login.html' }), async () => reply(PAGE)), 'Tenda router')
  assert.equal(await tenda.detect(reply('<title>TP-Link</title><input id="login-password">'), async () => null), null)
})

test('sign-in, wrong password once', async () => {
  await signedIn()
  await assert.rejects(driver().login({ ...CREDS, password: 'no' }), code('bad_credentials'))
  await assert.rejects(driver().login({ ...CREDS, password: 'no', known: true }), code('bad_credentials'))
  assert.equal(logins, 3)
})

test('info, wan, and one new sign-in after the session expires', async () => {
  const d = await signedIn()
  assert.equal((await d.info()).model, 'AC10')
  session = 'gone'
  assert.deepEqual(await d.wan!(), { connected: true, type: 'PPPoE', ip: '41.1.1.1', gateway: undefined, dns: ['8.8.8.8'], uptimeSec: undefined })
  assert.equal(logins, 2)
})

test('block and unblock, and a block the router ignores', async () => {
  const d = await signedIn()
  await d.setBlocked!(PHONE, true, 'phone')
  assert.deepEqual((await d.devices()).map((x) => [x.mac, x.blocked]), [[PHONE, true]])
  await d.setBlocked!(PHONE, false, 'phone')
  assert.equal((await d.devices())[0]!.blocked, false)
  ignore = true
  await assert.rejects(d.setBlocked!(PHONE, true, 'phone'), code('rejected'))
})

test('wifi and lan change only what was asked', async () => {
  const d = await signedIn()
  await d.setWifi!('5', { ssid: 'New' })
  assert.equal(wifi.ssid_5g, 'New')
  assert.equal(wifi.ssid, 'Home')
  await d.setLan!({ dnsAuto: false, dns: ['1.1.1.1'] })
  assert.deepEqual((await d.lan!()).dns, ['1.1.1.1'])
  assert.equal(lan.startIp, '192.168.0.100')
  ignore = true
  await assert.rejects(d.setWifi!('2.4', { password: 'another-pass' }), code('rejected'))
  await assert.rejects(d.setLan!({ leaseSec: 60 }), code('rejected'))
})

test('forwards, UPnP and reboot', async () => {
  const d = await signedIn()
  const f = { name: '', enabled: true, protocol: 'TCP' as const, externalStart: 8080, externalEnd: 8080, internalIp: '192.168.0.5', internalPort: 80 }
  await d.addForward!(f)
  const [added] = await d.forwards!()
  assert.deepEqual(added, { ...f, id: '192.168.0.5,80,8080,1' })
  await d.removeForward!(added!.id)
  assert.equal(rules.length, 0)
  await d.setToggle!('upnp', '0')
  assert.equal((await d.toggles!())[0]!.value, '0')
  await d.reboot!()
  assert.ok(rebooted)
})

test('an allow list is neither reported as blocked nor edited', async () => {
  const d = await signedIn()
  filter = 'white'
  black = [{ deviceId: PHONE.toLowerCase(), devName: 'phone' }]
  assert.ok((await d.devices()).every((x) => !x.blocked))
  await assert.rejects(d.setBlocked!(PHONE, false, 'phone'), code('unsupported'))
  assert.equal(black.length, 1)
})

test('a failed post is not sent again', async () => {
  const d = await signedIn()
  broken = true
  await assert.rejects(d.setToggle!('upnp', '0'), code('rejected'))
  assert.deepEqual([posts, logins], [1, 1])
})

test('nothing is posted when the router withheld a password or a network field', async () => {
  const d = await signedIn()
  delete wifi.wrlPwd_5g
  await assert.rejects(d.setWifi!('2.4', { ssid: 'x' }), code('unsupported'))
  assert.equal(wifi.ssid, 'Home')
  delete lan.startIp
  await assert.rejects(d.setLan!({ leaseSec: 60 }), code('unsupported'))
  assert.equal(lan.leaseTime, '86400')
})

test('a range outside the network is refused', async () => {
  const d = await signedIn()
  await assert.rejects(d.setLan!({ rangeStart: '10.0.0.5' }), code('invalid'))
  assert.equal(lan.startIp, '192.168.0.100')
})

test('a router that was away or restarted is signed in to again', async () => {
  await comesBack(await signedIn(), [{ status: 302 }])
})
