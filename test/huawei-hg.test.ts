import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, beforeEach, test } from 'node:test'
import { huaweiHg } from '../server/drivers/huawei-hg.ts'
import { RouterHttp } from '../server/drivers/http.ts'
import type { RouterError } from '../server/drivers/types.ts'
import { comesBack } from './comes-back.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const PHONE = 'AA:BB:CC:00:00:01'
const CREDS = { username: 'admin', password: 'right-pass' }

const net = (n: number, ssid: string) => ({
  ID: `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${n}.`, WifiSsid: ssid, WifiSsidEnable: true, WifiEnable: true,
  FrequencyBand: '2.4GHz', BeaconType: '11i', IEEEiEncryptionMode: 'AES', WpaPreSharedKey: '********', WifiHideBroadcast: false,
  X_WlanIsolateControl: false, Channel: 0, TransmitPower: 100, WlanStandard: 'b/g/n', X_Wlan11NBWControl: '20_40',
})

let gen = 0, authed = false, logins = 0, fault = '', ignore = false
let rules: Record<string, unknown>[] = []
let posts: { path: string; action?: string; data?: unknown }[] = []
const csrf = () => ({ csrf_param: `p${gen}`, csrf_token: `t${gen}` })

beforeEach(() => { authed = false; logins = 0; fault = ''; ignore = false; rules = []; posts = [] })

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', () => {
    const path = req.url!
    const send = (body: unknown) => res.end(`while(1); /*${JSON.stringify(body)}*/`)
    if (req.method === 'GET') {
      if (path === '/' || path === '/html/advance.html') {
        gen++
        return res.end(`<meta name="csrf_param" content="p${gen}"/>\n<meta name="csrf_token" content="t${gen}"/>`)
      }
      const reads: Record<string, unknown> = {
        '/api/system/HostInfo': [
          { MACAddress: PHONE, IPAddress: '192.168.1.9', HostName: 'phone', ActualName: '', Active: true, Active46: true, Layer2Interface: 'SSID1', Rssi: '-36' },
          { MACAddress: '10:20:30:00:00:02', IPAddress: '192.168.1.2', HostName: 'pc', ActualName: 'Desk', Active: false, Layer2Interface: 'LAN2' },
        ],
        '/api/ntwk/macfilter': rules,
        '/api/ntwk/WlanBasic': wlan,
      }
      if (!authed || !(path in reads)) return res.writeHead(404).end()
      return send(reads[path])
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const fresh = body.csrf.csrf_token === `t${gen}` && body.csrf.csrf_param === `p${gen}`
    gen++
    if (!fresh) return send({ errcode: 1, ...csrf() })
    if (path === '/api/system/user_login') {
      logins++
      const expected = sha(CREDS.username + Buffer.from(sha(CREDS.password)).toString('base64') + body.csrf.csrf_param + body.csrf.csrf_token)
      const category = fault || (body.data.Password === expected ? 'ok' : 'user_pass_err')
      authed = category === 'ok'
      return send({ errorCategory: category, ...csrf() })
    }
    if (!authed) return res.writeHead(404).end()
    posts.push({ path, action: body.action, data: body.data })
    if (!ignore && path === '/api/ntwk/macfilter') {
      if (body.action === 'create') rules.push({ ...body.data, ID: 'InternetGatewayDevice.X_FireWall.TimeRule.1.' })
      if (body.action === 'delete') rules = rules.filter((r) => r.ID !== body.data.ID)
    }
    if (!ignore && body.action === 'AllSsidSettings') {
      wlan = wlan.map((w, i) => ({ ...w, WifiSsid: body.data[i].ssid }))
    }
    send({ errcode: 0, ...csrf() })
  })
})
let wlan = [net(1, 'Home'), net(2, 'Spare')]
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
after(() => server.close())

const driver = () => huaweiHg.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
const code = (c: string) => (e: RouterError) => e.code === c
async function signedIn() {
  const d = driver()
  await d.login(CREDS)
  return d
}

test('login: ok, wrong password once, locked, busy', async () => {
  await signedIn()
  await assert.rejects(driver().login({ ...CREDS, password: 'nope' }), code('bad_credentials'))
  assert.equal(logins, 2)
  for (const [category, want] of [['Three_time_err', 'locked'], ['Duplicate_login', 'session_busy'], ['Too_Many_user', 'session_busy']] as const) {
    fault = category
    await assert.rejects(driver().login(CREDS), code(want))
  }
})

test('devices are parsed', async () => {
  const [phone, pc] = await (await signedIn()).devices()
  assert.deepEqual(phone, { mac: PHONE, ip: '192.168.1.9', hostname: 'phone', online: true, blocked: false, band: '2.4', rssiDbm: -36 })
  assert.equal(pc!.hostname, 'Desk')
  assert.equal(pc!.band, 'lan')
})

test('block then unblock', async () => {
  const d = await signedIn()
  await d.setBlocked!(PHONE, true, 'phone')
  assert.equal((await d.devices())[0]!.blocked, true)
  await d.setBlocked!(PHONE, false, 'phone')
  assert.equal((await d.devices())[0]!.blocked, false)
  assert.deepEqual(posts.map((p) => p.action), ['create', 'delete'])
})

test('an expired session signs in again once; a stale token is renewed', async () => {
  const d = await signedIn()
  authed = false
  assert.equal((await d.devices()).length, 2)
  assert.equal(logins, 2)
  gen++
  await d.setBlocked!(PHONE, true, 'phone')
  assert.equal(rules.length, 1)
})

test('renaming one SSID sends every network with its other fields', async () => {
  const d = await signedIn()
  await d.setWifi!(net(1, '').ID, { ssid: 'New' })
  const data = posts[0]!.data as Record<string, unknown>[]
  assert.deepEqual(data[0], {
    ID: net(1, '').ID, ssid: 'New', ssidenable: true, isolate: false, advertisement: 1,
    beacontype: '11i', wpaencmode: 'AES', wpakey: '********',
  })
  assert.equal(data[1]!.ssid, 'Spare')
})

test('a write the router ignores is rejected', async () => {
  const d = await signedIn()
  ignore = true
  await assert.rejects(d.setBlocked!(PHONE, true, 'phone'), code('rejected'))
  await assert.rejects(d.setWifi!(net(1, '').ID, { ssid: 'Other' }), code('rejected'))
})

test('a router that was away or restarted is signed in to again', async () => {
  await comesBack(await signedIn(), [{ status: 404 }, { status: 404 }])
})
