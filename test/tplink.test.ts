import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt, constants } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { tplink } from '../server/drivers/tplink.ts'
import { RouterHttp } from '../server/drivers/http.ts'
import { comesBack } from './comes-back.ts'

const pair = generateKeyPairSync('rsa', { modulusLength: 512 })
const jwk = pair.publicKey.export({ format: 'jwk' })
const hex = (s: string) => Buffer.from(s, 'base64url').toString('hex')

async function fake(t: { after: (f: () => void) => void }, o: { forbid?: number; rebootError?: number } = {}) {
  let key = '', iv = ''
  const sent: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const path = req.url!.split('?')[0]
      if (path === '/cgi/getGDPRParm') return res.end(`var ee="${hex(jwk.e!)}";\nvar nn="${hex(jwk.n!)}";\nvar seq="1000";\n$.ret=0;`)
      if (path === '/') return res.end('<script>var token="tok";</script>')
      const sign = Buffer.from(body.match(/sign=(\w+)/)![1]!, 'hex')
      let plain = ''
      for (let i = 0; i < sign.length; i += 64) {
        plain += privateDecrypt({ key: pair.privateKey, padding: constants.RSA_NO_PADDING }, sign.subarray(i, i + 64)).toString().replace(/\0+$/, '')
      }
      const k = plain.match(/key=(\d+)&iv=(\d+)/)
      if (k) [, key, iv] = k as unknown as [string, string, string]
      const d = createDecipheriv('aes-128-cbc', key, iv)
      const data = Buffer.concat([d.update(Buffer.from(body.match(/data=(.+)/)![1]!.trim(), 'base64')), d.final()]).toString()
      sent.push(data)
      let out = '[error]0'
      if (data.includes('/cgi/login')) {
        const ok = data.includes(`Passwd=${Buffer.from('pw').toString('base64')}`)
        out = ok && !o.forbid ? '[cgi]0\n$.ret=0;\n[error]0' : `$.ret=71233;\nvar currAuthTimes=1;\nvar currForbidTime=${o.forbid ?? 0};`
      } else if (data.includes('LAN_HOST_ENTRY')) {
        out = '[1,0,0,0,0,0]0\nIPAddress=192.168.1.10\nMACAddress=aa:bb:cc:11:22:33\nhostName=Phone\nX_TP_ConnType=3\nactive=1\n[2,0,0,0,0,0]0\nIPAddress=192.168.1.11\nMACAddress=aa:bb:cc:11:22:44\nhostName=TV\nX_TP_ConnType=0\nactive=0\n[error]0'
      } else if (data.includes('ACT_REBOOT')) out = `[error]${o.rebootError ?? 0}`
      const c = createCipheriv('aes-128-cbc', key, iv)
      res.end(Buffer.concat([c.update(out), c.final()]).toString('base64'))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const driver = tplink.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
  return { driver, sent }
}
const creds = { username: 'admin', password: 'pw' }

test('login: ok, wrong, locked', async (t) => {
  await (await fake(t)).driver.login(creds)
  const bad = await fake(t)
  await assert.rejects(bad.driver.login({ ...creds, password: 'no' }), { code: 'bad_credentials' })
  assert.equal(bad.sent.length, 1)
  await assert.rejects((await fake(t, { forbid: 600 })).driver.login(creds), { code: 'locked' })
})

test('devices', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual((await driver.devices()).map((d) => [d.mac, d.band, d.online]), [['AA:BB:CC:11:22:33', '5', true], ['AA:BB:CC:11:22:44', 'lan', false]])
})

test('reboot: accepted and refused', async (t) => {
  const ok = await fake(t)
  await ok.driver.login(creds)
  await ok.driver.reboot!()
  assert.match(ok.sent.at(-1)!, /^7\r\n\[ACT_REBOOT#0,0,0,0,0,0#0,0,0,0,0,0\]0,0/)
  const no = await fake(t, { rebootError: 9005 })
  await no.driver.login(creds)
  await assert.rejects(no.driver.reboot!(), { code: 'rejected' })
})

type Obj = { oid: string; stack: string; f: Record<string, string> }

/** A small data model behind the act list: GET/GL answer from it, SET/ADD/DEL change it. */
async function box(t: { after: (f: () => void) => void }, o: { plain?: boolean; ignore?: boolean; fail?: boolean } = {}) {
  const at = (oid: string, stack: string, f: Record<string, string>): Obj => ({ oid, stack, f })
  let objs: Obj[] = [
    at('LAN_HOST_ENTRY', '1,0,0,0,0,0', { IPAddress: '192.168.1.10', MACAddress: 'aa:bb:cc:11:22:33', hostName: 'Phone', X_TP_ConnType: '3', active: '1' }),
    at('LAN_WLAN', '1,1,0,0,0,0', { SSID: 'Home', enable: '1', X_TP_Band: '2.4GHz', BeaconType: '11i', IEEE11iAuthenticationMode: 'PSKAuthentication', IEEE11iEncryptionModes: 'AESEncryption', X_TP_PreSharedKey: 'oldpassword' }),
    at('FIREWALL', '0,0,0,0,0,0', { enable: '0', firewallMode: '1' }),
    at('LAN_HOST_CFG', '1,0,0,0,0,0', { DHCPServerEnable: '1', minAddress: '192.168.1.100', maxAddress: '192.168.1.199', DHCPLeaseTime: '86400', DNSServers: '192.168.1.1,0.0.0.0', IPRouters: '192.168.1.1', DHCPRelay: '0' }),
    at('LAN_IP_INTF', '1,1,0,0,0,0', { IPInterfaceIPAddress: '192.168.1.1', IPInterfaceSubnetMask: '255.255.255.0' }),
    at('WAN_PPP_CONN', '2,1,1,0,0,0', { enable: '1', connectionStatus: 'Connected' }),
    at('UPNP_CFG', '0,0,0,0,0,0', { enable: '1' }),
  ]
  let key = '', iv = '', n = 0, writes = 0
  const run = (types: string[], body: string) => {
    let out = ''
    const parts = body.split(/(?=^\[)/m).filter(Boolean)
    parts.forEach((part, i) => {
      const [head, ...attrs] = part.split('\r\n').filter(Boolean)
      const [, oid, stack] = head!.match(/^\[([^#]+)#([\d,]+)#/)!
      const type = types[i]
      const f = Object.fromEntries(attrs.map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]))
      const same = (x: Obj) => x.oid === oid && (stack === '0,0,0,0,0,0' || x.stack === stack)
      if (type === '1' || type === '5') {
        for (const x of objs.filter((x) => x.oid === oid)) out += `[${x.stack}]${i}\n${Object.entries(x.f).map(([k, v]) => `${k}=${v}\n`).join('')}`
      } else if (o.ignore) return
      else if (type === '2') Object.assign(objs.find(same)!.f, f)
      else if (type === '3') objs.push(at(oid!, `9,${++n},0,0,0,0`, f))
      else if (type === '4') objs = objs.filter((x) => !(x.oid === oid && x.stack === stack))
    })
    return `${out}[error]0`
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const [path, query] = req.url!.split('?')
      const parm = `var ee="${hex(jwk.e!)}";\nvar nn="${hex(jwk.n!)}";\nvar seq="1000";\n$.ret=0;`
      if (path === '/') return res.end('<script>var token="tok";</script>')
      if (o.plain) {
        if (path === '/cgi/getGDPRParm') return res.writeHead(404).end()
        if (path === '/cgi/getParm') return res.end(parm)
        if (path === '/cgi/login') {
          const raw = privateDecrypt({ key: pair.privateKey, padding: constants.RSA_NO_PADDING }, Buffer.from(new URLSearchParams(query).get('Passwd')!, 'hex'))
          return res.end(raw.subarray(raw.indexOf(0, 2) + 1).toString() === Buffer.from('pw').toString('base64') ? '$.ret=0;' : '$.ret=71233;')
        }
        if (req.headers.tokenid !== 'tok') return res.writeHead(403).end()
        return res.end(run(query!.split('&'), body))
      }
      if (path === '/cgi/getGDPRParm') return res.end(parm)
      const sign = Buffer.from(body.match(/sign=(\w+)/)![1]!, 'hex')
      let signed = ''
      for (let i = 0; i < sign.length; i += 64) signed += privateDecrypt({ key: pair.privateKey, padding: constants.RSA_NO_PADDING }, sign.subarray(i, i + 64)).toString().replace(/\0+$/, '')
      const k = signed.match(/key=(\d+)&iv=(\d+)/)
      if (k) [, key, iv] = k as unknown as [string, string, string]
      const d = createDecipheriv('aes-128-cbc', key, iv)
      const data = Buffer.concat([d.update(Buffer.from(body.match(/data=(.+)/)![1]!.trim(), 'base64')), d.final()]).toString()
      if (o.fail && /^2\r\n/.test(data)) return void (writes++, res.writeHead(500).end())
      const cut = data.indexOf('\r\n')
      const out = data.includes('/cgi/login') ? '$.ret=0;\n[error]0' : run(data.slice(0, cut).split('&'), data.slice(cut + 2))
      const c = createCipheriv('aes-128-cbc', key, iv)
      res.end(Buffer.concat([c.update(out), c.final()]).toString('base64'))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const driver = tplink.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
  await driver.login(creds)
  return { driver, writes: () => writes, find: (oid: string) => objs.filter((x) => x.oid === oid).map((x) => x.f) }
}

test('unencrypted /cgi: sign-in and read', async (t) => {
  const { driver } = await box(t, { plain: true })
  assert.equal((await driver.devices())[0]!.hostname, 'Phone')
  await assert.rejects(driver.login({ ...creds, password: 'no' }), { code: 'bad_credentials' })
})

test('wifi: read, write, ignored write', async (t) => {
  const { driver, find } = await box(t)
  assert.deepEqual((await driver.wifi!()).map((w) => [w.band, w.ssid, w.password]), [['2.4', 'Home', 'oldpassword']])
  await driver.setWifi!('1,1,0,0,0,0', { ssid: 'New', password: 'newpassword' })
  assert.equal(find('LAN_WLAN')[0]!.X_TP_PreSharedKey, 'newpassword')
  await assert.rejects(driver.setWifi!('1,1,0,0,0,0', { ssid: 'a\r\nEnable=0' }), { code: 'invalid' })
  await assert.rejects((await box(t, { ignore: true })).driver.setWifi!('1,1,0,0,0,0', { ssid: 'x' }), { code: 'rejected' })
})

test('no blocking: the access control mode field is unverified', async (t) => {
  const { driver } = await box(t)
  assert.equal(driver.setBlocked, undefined)
  assert.equal((await driver.devices())[0]!.blocked, false)
})

test('a change is never sent twice after a 500', async (t) => {
  const o = { fail: false }
  const { driver, writes } = await box(t, o)
  o.fail = true
  await assert.rejects(driver.setToggle!('upnp', '0'), { code: 'rejected' })
  assert.equal(writes(), 1)
})

test('lan, forwards and UPnP', async (t) => {
  const { driver, find } = await box(t)
  assert.deepEqual([(await driver.lan!()).routerIp, (await driver.lan!()).dnsAuto], ['192.168.1.1', true])
  await driver.setLan!({ dnsAuto: false, dns: ['1.1.1.1'] })
  assert.equal(find('LAN_HOST_CFG')[0]!.DNSServers, '1.1.1.1,0.0.0.0')
  assert.equal(find('LAN_HOST_CFG')[0]!.minAddress, '192.168.1.100')
  await assert.rejects(driver.setLan!({ rangeStart: '10.0.0.1' }), { code: 'invalid' })
  await driver.addForward!({ name: 'web', enabled: true, protocol: 'TCP/UDP', externalStart: 80, externalEnd: 80, internalIp: '192.168.1.10', internalPort: 8080 })
  const [f] = await driver.forwards!()
  assert.deepEqual([f!.protocol, f!.internalPort], ['TCP/UDP', 8080])
  await driver.removeForward!(f!.id)
  assert.deepEqual(await driver.forwards!(), [])
  await driver.setToggle!('upnp', '0')
  assert.equal((await driver.toggles!())[0]!.value, '0')
})

test('detect', async () => {
  const page = (text: string) => tplink.detect({ status: 200, headers: {}, text, raw: Buffer.from(text) }, async () => null)
  assert.equal(await page('<title>Archer VR600</title><script src="cgi/getGDPRParm"></script>'), 'Archer VR600')
  assert.equal(await page('TD-W9960 cgi/getGDPRParm'), 'TD-W9960')
  assert.equal(await page('<title>Archer C50</title> cgi/getParm'), null)
  assert.equal(await page('<title>Archer C6</title> /cgi-bin/luci'), null)
})

test('a router that was away or restarted is signed in to again', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  await comesBack(driver, [{ status: 403 }])
})
