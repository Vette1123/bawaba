import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { constants, createCipheriv, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { tplinkWeb } from '../server/drivers/tplink-web.ts'
import { RouterHttp } from '../server/drivers/http.ts'
import { comesBack } from './comes-back.ts'

const pair = generateKeyPairSync('rsa', { modulusLength: 1024 })
const jwk = pair.publicKey.export({ format: 'jwk' })
const hex = (s: string) => Buffer.from(s, 'base64url').toString('hex')
const KEY = [hex(jwk.n!), hex(jwk.e!)]
// PKCS#1 v1.5 removed by hand: Node refuses it on private decryption.
const open = (h: string) => {
  const raw = privateDecrypt({ key: pair.privateKey, padding: constants.RSA_NO_PADDING }, Buffer.from(h, 'hex'))
  return raw.subarray(raw.indexOf(0, 2) + 1).toString()
}
const creds = { username: 'admin', password: 'secretpw' }

async function fake(t: { after: (f: () => void) => void }, o: { simple?: boolean; busy?: boolean; locked?: boolean; ignore?: boolean; white?: boolean } = {}) {
  const state = {
    logins: 0, expire: false,
    wifi: { wireless_2g: { wireless_2g_ssid: 'Home', wireless_2g_enable: 'on', wireless_2g_psk_key: 'oldpassword', wireless_2g_encryption: 'psk' }, guest_2g: { ssid: 'Guest', enable: 'off' } } as Record<string, Record<string, string>>,
    access: { enable: 'off', mode: o.white ? 'white' : 'black', list: [] as { name: string; mac: string }[] },
    dhcp: { enable: 'on', ipaddr_start: '192.168.0.100', ipaddr_end: '192.168.0.199', leasetime: '120', pri_dns: '', snd_dns: '' } as Record<string, string>,
  }
  let key = '', iv = ''
  const handle = (path: string, f: URLSearchParams): object => {
    const form = path.split('form=')[1]!
    const op = f.get('operation')
    const ok = (data: unknown) => ({ success: true, data })
    if (path.startsWith('login')) {
      if (form === 'keys') return ok({ password: KEY })
      if (form === 'auth') return o.simple ? { success: false } : ok({ seq: 500, key: KEY })
      state.logins++
      if (f.has('confirm')) throw new Error('forced sign-in')
      if (o.busy) return { success: false, errorcode: 'user conflict' }
      if (o.locked) return { success: false, errorcode: 'exceeded max attempts' }
      if (open(f.get('password')!) !== creds.password) return { success: false, errorcode: 'login failed', data: { attemptsAllowed: 4 } }
      return ok({ stok: 'abc' })
    }
    if (path.startsWith('admin/firmware')) return ok({ model: 'Archer C6', firmware_version: '1.1', hardware_version: 'v2' })
    if (path.startsWith('admin/status')) {
      return ok({ lan_macaddr: 'AA-00-00-00-00-01', cpu_usage: 0.25, access_devices_wireless_host: [{ macaddr: 'AA-BB-CC-11-22-33', ipaddr: '192.168.0.101', hostname: 'Phone', wire_type: '5G' }] })
    }
    if (path.startsWith('admin/wireless')) {
      const w = state.wifi[form]
      if (!w) return { success: false }
      if (op === 'write' && !o.ignore) for (const [k, v] of f) if (k !== 'operation') w[k] = v
      return ok(w)
    }
    if (form === 'enable') { if (op === 'write') state.access.enable = f.get('enable')!; return ok({ enable: state.access.enable }) }
    if (form === 'mode') { if (op === 'write') state.access.mode = f.get('access_mode')!; return ok({ access_mode: state.access.mode }) }
    if (form === 'black_list') {
      if (op === 'insert') state.access.list.unshift(JSON.parse(f.get('new')!))
      if (op === 'remove') state.access.list.splice(Number(f.get('index')), 1)
      return ok(state.access.list.length ? state.access.list : {})
    }
    if (form === 'status_ipv4') return ok({ lan_ipv4_ipaddr: '192.168.0.1', lan_ipv4_netmask: '255.255.255.0', wan_ipv4_ipaddr: '10.0.0.2', wan_ipv4_pridns: '8.8.8.8' })
    if (form === 'setting') { if (op === 'write') for (const [k, v] of f) if (k !== 'operation') state.dhcp[k] = v; return ok(state.dhcp) }
    return ok({})
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const [, stok, path] = req.url!.match(/;stok=([^/]*)\/(.*)$/)!
      let form = new URLSearchParams(body)
      const wrapped = form.has('sign')
      if (wrapped) {
        const signed = form.get('sign')!.match(/.{256}/g)!.map(open).join('')
        const k = signed.match(/k=(\w+)&i=(\w+)/)
        if (k) [, key, iv] = k as unknown as [string, string, string]
        const data = form.get('data')!
        assert.equal(Number(signed.match(/s=(\d+)/)![1]), 500 + data.length)
        const d = createDecipheriv('aes-128-cbc', key, iv)
        form = new URLSearchParams(Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString())
        if (form.get('operation') === 'login' && open(form.get('password')!) === creds.password) assert.ok(signed.includes(`h=${createHash('md5').update('admin' + creds.password).digest('hex')}&`))
      }
      if (stok && (stok !== 'abc' || state.expire)) {
        state.expire = false
        res.writeHead(403).end()
        return
      }
      const out = handle(path!, form) as { data?: unknown }
      if (wrapped) {
        const c = createCipheriv('aes-128-cbc', key, iv)
        return res.end(JSON.stringify({ data: Buffer.concat([c.update(JSON.stringify(out)), c.final()]).toString('base64') }))
      }
      res.end(JSON.stringify(out))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const driver = tplinkWeb.create(new RouterHttp('127.0.0.1', { secure: false, port: (server.address() as AddressInfo).port }))
  return { driver, state }
}

test('sign-in: encrypted and plain, wrong, busy, locked', async (t) => {
  for (const simple of [false, true]) {
    const { driver } = await fake(t, { simple })
    await driver.login(creds)
    assert.equal((await driver.info()).model, 'Archer C6')
    await assert.rejects(driver.login({ ...creds, password: 'wrongpass' }), { code: 'bad_credentials', detail: { code: 'login failed', attemptsLeft: 4 } })
  }
  const busy = await fake(t, { busy: true })
  await assert.rejects(busy.driver.login(creds), { code: 'session_busy' })
  assert.equal(busy.state.logins, 1)
  await assert.rejects((await fake(t, { locked: true })).driver.login(creds), { code: 'locked' })
})

test('reads, with one expired session', async (t) => {
  const { driver, state } = await fake(t)
  await driver.login(creds)
  state.expire = true
  assert.deepEqual((await driver.devices()).map((d) => [d.mac, d.band]), [['AA:BB:CC:11:22:33', '5']])
  assert.equal(state.logins, 2)
  assert.equal((await driver.wan!()).ip, '10.0.0.2')
  assert.deepEqual((await driver.wifi!()).map((w) => [w.ssid, w.guest]), [['Home', undefined], ['Guest', true]])
  await driver.reboot!()
})

test('writes are read back', async (t) => {
  const { driver, state } = await fake(t)
  await driver.login(creds)
  await driver.setWifi!('wireless_2g', { ssid: 'New', password: 'newpassword' })
  assert.equal(state.wifi.wireless_2g!.wireless_2g_psk_key, 'newpassword')
  await driver.setBlocked!('aa:bb:cc:11:22:33', true, 'Phone')
  assert.equal((await driver.devices())[0]!.blocked, true)
  await driver.setBlocked!('aa:bb:cc:11:22:33', false, 'Phone')
  assert.deepEqual(state.access.list, [])
  await driver.setLan!({ dns: ['1.1.1.1'], leaseSec: 3600 })
  assert.deepEqual([state.dhcp.pri_dns, state.dhcp.leasetime, state.dhcp.ipaddr_start], ['1.1.1.1', '60', '192.168.0.100'])
  assert.equal((await driver.lan!()).leaseSec, 3600)
  const stubborn = await fake(t, { ignore: true })
  await stubborn.driver.login(creds)
  await assert.rejects(stubborn.driver.setWifi!('wireless_2g', { ssid: 'x' }), { code: 'rejected' })
  const white = await fake(t, { white: true })
  await white.driver.login(creds)
  white.state.access.enable = 'on'
  await assert.rejects(white.driver.setBlocked!('aa:bb:cc:11:22:33', true, 'Phone'), { code: 'unsupported' })
})

test('detect', async () => {
  const keys = JSON.stringify({ success: true, data: { password: KEY } })
  const reply = (text: string) => ({ status: 200, headers: {}, text, raw: Buffer.from(text) })
  const run = (page: string, probe: string) => tplinkWeb.detect(reply(page), async () => reply(probe))
  assert.equal(await run('<script src="/webpages/js/app.js"></script>', keys), 'TP-Link Archer')
  assert.equal(await run('<a href="/cgi-bin/luci">OpenWrt LuCI</a>', keys), null)
  assert.equal(await run('tplink /webpages/', '<html>404</html>'), null)
})

test('a switched-off list with other devices is not switched on; a range outside the network is refused', async (t) => {
  const { driver, state } = await fake(t)
  await driver.login(creds)
  state.access.list.push({ name: 'old', mac: 'AA-BB-CC-99-99-99' })
  await assert.rejects(driver.setBlocked!('aa:bb:cc:11:22:33', true, 'Phone'), { code: 'unsupported' })
  assert.deepEqual([state.access.enable, state.access.list.length], ['off', 1])
  await assert.rejects(driver.setLan!({ rangeStart: '10.0.0.5' }), { code: 'invalid' })
  await assert.rejects(driver.setLan!({ rangeStart: '192.168.0.250' }), { code: 'invalid' })
  assert.equal(state.dhcp.ipaddr_start, '192.168.0.100')
})

test('detect: a page that says decodeURIComponent is not a Deco', async () => {
  const reply = (text: string) => ({ status: 200, headers: {}, text, raw: Buffer.from(text) })
  const keys = JSON.stringify({ success: true, data: { password: KEY } })
  assert.equal(await tplinkWeb.detect(reply('/webpages/ decodeURIComponent'), async () => reply(keys)), 'TP-Link Archer')
  assert.equal(await tplinkWeb.detect(reply('/webpages/ Deco M4'), async () => reply(keys)), null)
})

test('a router that was away or restarted is signed in to again', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  await comesBack(driver, [{ status: 403 }])
})
