import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createCipheriv, createDecipheriv } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { fiberhome } from '../server/drivers/fiberhome.ts'
import { RouterHttp } from '../server/drivers/http.ts'
import { comesBack } from './comes-back.ts'

const ACS = 'abcdef0123456789ABCDEFghijklm' // chars 6..-7 are the 16-byte key
const KEY = ACS.substring(6).slice(0, -7)
const aes = (s: string, key: string) => {
  const c = createCipheriv('aes-128-cbc', key, key)
  return Buffer.concat([c.update(s), c.final()]).toString('hex').toUpperCase()
}
const unaes = (h: string) => {
  const d = createDecipheriv('aes-128-cbc', KEY, KEY)
  return Buffer.concat([d.update(Buffer.from(h, 'hex')), d.final()]).toString()
}

async function fake(t: { after: (f: () => void) => void }, o: { loginResult?: number; ignoreWrites?: boolean } = {}) {
  const wifi = { index: '1', Enable: '1', isolation_enable: '0', X_FH_SSIDHide: '0', BeaconType: '11i', WPAEncryptionModes: 'AESEncryption', ssid: 'home', psk: 'oldpass123' }
  const writes: URLSearchParams[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const p = new URLSearchParams(body || req.url!.split('?')[1])
      const m = p.get('ajaxmethod')
      let out: unknown = {}
      if (m === 'get_acs_random') out = { acsRandom: ACS, sessionid: 'S1' }
      if (m === 'do_login') out = { login_result: o.loginResult ?? (unaes(p.get('loginpd')!) === 'pw' ? 0 : 4) }
      if (m === 'get_all_devices_info') out = { devices: [{ mac: 'aa-bb-cc-11-22-33', ip: '192.168.1.10', hostname: 'Phone', interface: '5GHz', rssi: -54, active: 1 }] }
      if (m === 'get_wifi_status') out = { wifi_status: [{ ...wifi, SSID: aes(wifi.ssid, '6HTTk7Vd6EkgkLVL'), PreSharedKey: aes(wifi.psk, '6HTTk7Vd6EkgkLVL') }] }
      if (m === 'setWlanAdvancedCfg') {
        writes.push(p)
        if (!o.ignoreWrites) Object.assign(wifi, { ssid: unaes(p.get('SSID')!), psk: unaes(p.get('PreSharedKey')!) })
      }
      res.end(JSON.stringify(out))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const driver = fiberhome.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
  return { driver, writes }
}
const creds = { username: 'admin', password: 'pw' }

test('login: ok, wrong, busy, locked', async (t) => {
  await (await fake(t)).driver.login(creds)
  await assert.rejects((await fake(t)).driver.login({ ...creds, password: 'no' }), { code: 'bad_credentials' })
  await assert.rejects((await fake(t, { loginResult: 1 })).driver.login(creds), { code: 'session_busy' })
  await assert.rejects((await fake(t, { loginResult: 2 })).driver.login(creds), { code: 'locked' })
})

test('devices', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual(await driver.devices(), [{ mac: 'AA:BB:CC:11:22:33', band: '5', blocked: false, ip: '192.168.1.10', hostname: 'Phone', online: true, rssiDbm: -54 }])
})

test('setWifi keeps untouched fields and sticks', async (t) => {
  const { driver, writes } = await fake(t)
  await driver.login(creds)
  await driver.setWifi!('2.4:1', { ssid: 'new' })
  assert.equal(writes[0]!.get('isolation_enable'), '0')
  assert.equal(unaes(writes[0]!.get('PreSharedKey')!), 'oldpass123')
})

test('setWifi that does not stick is rejected', async (t) => {
  const { driver } = await fake(t, { ignoreWrites: true })
  await driver.login(creds)
  await assert.rejects(driver.setWifi!('2.4:1', { ssid: 'new' }), { code: 'rejected' })
})

test('a router that was away or restarted is signed in to again', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  await comesBack(driver, [{ text: '{"session_valid":0}' }, { text: '{"session_valid":0}' }])
})
