import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createCipheriv, createDecipheriv, generateKeyPairSync, privateDecrypt, constants } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { tplink } from '../server/drivers/tplink.ts'
import { RouterHttp } from '../server/drivers/http.ts'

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
