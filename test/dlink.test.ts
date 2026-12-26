import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, beforeEach, test } from 'node:test'
import { dlink } from '../server/drivers/dlink.ts'
import { RouterHttp } from '../server/drivers/http.ts'
import type { RouterError } from '../server/drivers/types.ts'
import { comesBack } from './comes-back.ts'

const hmac = (k: string, d: string) => createHmac('md5', k).update(d).digest('hex').toUpperCase()
const CREDS = { username: 'Admin', password: 'right-pass' }
const PHONE = 'AA:BB:CC:00:00:01'
const KEY = hmac('PUBLIC' + CREDS.password, 'CHALLENGE')

let authed = false, logins = 0, locked = false, ignore = false, rebooted = false, broken = false, posts = 0
let filters = '<Enabled>false</Enabled><IsAllowList>false</IsAllowList><MACList></MACList>'
let radio: Record<string, string> = {}
beforeEach(() => {
  broken = false; posts = 0
  authed = false; logins = 0; locked = false; ignore = false; rebooted = false
  filters = '<Enabled>false</Enabled><IsAllowList>false</IsAllowList><MACList></MACList>'
  radio = { Enabled: 'true', Mode: '802.11bgn', SSID: 'Home', SSIDBroadcast: 'true', ChannelWidth: '0', Channel: '0', SecondaryChannel: '0', QoS: 'true', TXPower: '100', Schedule: 'ALWAYS' }
})

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString()
    const uri = String(req.headers.soapaction)
    const action = uri.replace(/"/g, '').split('/').pop()!
    const send = (inner: string, result = 'OK') => res.end(`<soap:Envelope><soap:Body><${action}Response><${action}Result>${result}</${action}Result>${inner}</${action}Response></soap:Body></soap:Envelope>`)
    if (action === 'Login') {
      if (body.includes('<Action>request</Action>')) return send('<Challenge>CHALLENGE</Challenge><Cookie>c1</Cookie><PublicKey>PUBLIC</PublicKey>')
      logins++
      authed = !locked && body.includes(`<LoginPassword>${hmac(KEY, 'CHALLENGE')}</LoginPassword>`)
      return send('', locked ? 'lock' : authed ? 'success' : 'failed')
    }
    const [sig, time] = String(req.headers.hnap_auth).split(' ')
    if (!authed || req.headers.cookie !== 'uid=c1' || sig !== hmac(KEY, time + uri)) return res.writeHead(401).end()
    if (broken && action.startsWith('Set')) { posts++; return res.writeHead(500).end() }
    switch (action) {
      case 'GetDeviceSettings': return send('<ModelName>DIR-842</ModelName><FirmwareVersion>3.13</FirmwareVersion>')
      case 'GetClientInfo': return send(`<ClientInfoLists><ClientInfo><MacAddress>${PHONE}</MacAddress><IPv4Address>192.168.0.9</IPv4Address><Type>WiFi_5G</Type><DeviceName>phone</DeviceName><NickName></NickName></ClientInfo></ClientInfoLists>`)
      case 'GetMACFilters2': return send(filters)
      case 'SetMACFilters2': if (!ignore) filters = body.match(/<Enabled>[\s\S]*<\/MACList>/)![0]; return send('')
      case 'GetWLanRadioSettings':
        if (!body.includes('2.4GHz')) return send('', 'ERROR_BAD_RADIO')
        return send(Object.entries(radio).map(([k, v]) => `<${k}>${v}</${k}>`).join(''))
      case 'SetWLanRadioSettings':
        for (const k of Object.keys(radio)) radio[k] = body.match(new RegExp(`<${k}>([^<]*)</${k}>`))![1]!
        return send('')
      case 'Reboot': rebooted = true; return send('', 'REBOOT')
      default: return res.writeHead(404).end()
    }
  })
})
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
after(() => server.close())

const driver = () => dlink.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
const code = (c: string) => (e: RouterError) => e.code === c
async function signedIn() {
  const d = driver()
  await d.login(CREDS)
  return d
}

test('detect accepts HMAC-era D-Link HNAP only', async () => {
  const reply = (text: string) => ({ status: 200, headers: {}, text, raw: Buffer.from(text) })
  const page = (vendor: string, action: string) => async () => reply(`<VendorName>${vendor}</VendorName><ModelName>DIR-842</ModelName><string>http://purenetworks.com/HNAP1/${action}</string>`)
  assert.equal(await dlink.detect(reply(''), page('D-Link', 'GetClientInfo')), 'DIR-842')
  assert.equal(await dlink.detect(reply(''), page('Linksys', 'GetClientInfo')), null)
  assert.equal(await dlink.detect(reply(''), page('D-Link', 'GetWanSettings')), null)
})

test('sign-in, wrong password, locked', async () => {
  await signedIn()
  await assert.rejects(driver().login({ ...CREDS, password: 'no' }), code('bad_credentials'))
  locked = true
  await assert.rejects(driver().login(CREDS), code('locked'))
  assert.equal(logins, 3)
})

test('info, and one new sign-in after the session expires', async () => {
  const d = await signedIn()
  authed = false
  assert.equal((await d.info()).model, 'DIR-842')
  assert.equal(logins, 2)
})

test('block, unblock, and an ignored block', async () => {
  const d = await signedIn()
  await d.setBlocked!(PHONE, true, 'a<b')
  assert.equal((await d.devices())[0]!.blocked, true)
  await d.setBlocked!(PHONE, false, '')
  assert.equal((await d.devices())[0]!.blocked, false)
  ignore = true
  await assert.rejects(d.setBlocked!(PHONE, true, ''), code('rejected'))
})

test('wifi rename keeps the rest; password is refused; reboot', async () => {
  const d = await signedIn()
  const [net, ...rest] = await d.wifi!()
  assert.equal(rest.length, 0)
  await d.setWifi!(net!.id, { ssid: 'New', hidden: true })
  assert.deepEqual([radio.SSID, radio.SSIDBroadcast, radio.Mode], ['New', 'false', '802.11bgn'])
  await assert.rejects(d.setWifi!(net!.id, { password: 'secretpass' }), code('unsupported'))
  await d.reboot!()
  assert.ok(rebooted)
})

test('a switched-off filter keeps its saved list', async () => {
  const d = await signedIn()
  filters = '<Enabled>false</Enabled><IsAllowList>true</IsAllowList><MACList><MACInfo><MacAddress>AA:BB:CC:00:00:09</MacAddress></MACInfo></MACList>'
  const before = filters
  await assert.rejects(d.setBlocked!(PHONE, true, ''), code('unsupported'))
  assert.equal(filters, before)
})

test('a failed change is not sent again, and a partial Wi-Fi reply is not written back', async () => {
  const d = await signedIn()
  broken = true
  await assert.rejects(d.setWifi!('RADIO_2.4GHz', { ssid: 'x' }), code('rejected'))
  assert.deepEqual([posts, logins], [1, 1])
  broken = false
  delete radio.Mode
  await assert.rejects(d.setWifi!('RADIO_2.4GHz', { ssid: 'x' }), code('unsupported'))
  assert.equal(radio.SSID, 'Home')
})

test('a router that was away or restarted is signed in to again', async () => {
  await comesBack(await signedIn(), [{ status: 401 }])
})
