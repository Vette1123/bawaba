import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { zte } from '../server/drivers/zte.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const xml = (objs: Record<string, Record<string, string>[]>, error = 'SUCC') =>
  `<ajax_response_xml_root><IF_ERRORSTR>${error}</IF_ERRORSTR>${Object.entries(objs).map(([id, list]) =>
    `<${id}>${list.map((r) => `<Instance>${Object.entries(r).map(([k, v]) => `<ParaName>${k}</ParaName><ParaValue>${v}</ParaValue>`).join('')}</Instance>`).join('')}</${id}>`,
  ).join('')}</ajax_response_xml_root>`
const login = (extra = '') => `<title>ZXHN H188A</title><input id="Frm_Username">${extra}<script>addParameter("_sessionTOKEN", "111")</script>`

async function fake(t: TestContext, opts: { locked?: number; ignoreWrites?: boolean } = {}) {
  const dhcp: Record<string, string> = {
    _InstID: 'IGD', IPAddr: '10.0.0.138', SubnetMask: '255.255.255.0', ServerEnable: '1', MinAddress: '10.0.0.10',
    MaxAddress: '10.0.0.99', LeaseTime: '86400', DnsServerSource: '1', DNSServer1: '0.0.0.0', DNSServer2: '0.0.0.0',
  }
  const posts: URLSearchParams[] = []
  let signedIn = false
  let logins = 0
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const url = req.url!
    const f = new URLSearchParams(body)
    if (url === '/' && req.method === 'POST') {
      logins++
      signedIn = f.get('Password') === sha('right-pass' + '12345678') && f.get('_sessionTOKEN') === '111'
      return res.end(signedIn ? 'ok' : 'var login_err_msg = "Username or password is error";')
    }
    if (url.startsWith('/function_module/')) return res.end('<ajax_response_xml_root>12345678</ajax_response_xml_root>')
    if (!signedIn) return res.end(login(opts.locked ? `<script>var DiaplayLockTime = "${opts.locked}";</script>` : ''))
    if (url === '/') return res.end('<html>main</html>')
    if (url.startsWith('/getpage.lua')) return res.end('var _sessionTmpToken = "\\x39"; _sessionTmpToken = "\\x34\\x32";')
    if (req.method === 'POST') {
      assert.equal(req.headers.check, sha(body))
      posts.push(f)
      if (!opts.ignoreWrites) for (const k of Object.keys(dhcp)) if (f.has(k)) dhcp[k] = f.get(k)!
      return res.end(xml({}))
    }
    if (url.includes('WLAN_AccessDev')) {
      return res.end(xml({ OBJ_ACCESSDEV_ID: [{ MACAddress: 'aa:bb:cc:dd:ee:01', IPAddress: '10.0.0.11', HostName: 'My&#32;Phone', AliasName: 'SSID5' }] }))
    }
    if (url.includes('home_lanDevice')) {
      return res.end(xml({ OBJ_ACCESSDEV_ID: [{ MACAddress: 'aa:bb:cc:dd:ee:02', IPAddress: '10.0.0.12', HostName: 'pc', AliasName: 'LAN1' }] }))
    }
    if (url.includes('ParentCtrl')) {
      return res.end(xml({ OBJ_PARENT_ID: [{ _InstID: 'R1', ChildId: 'aa:bb:cc:dd:ee:03', Name: 'tv', Enable: '1', Week: '127', StartHour: '0', StartMin: '0', EndHour: '23', EndMin: '59', FilterMode: 'NotAllowed' }] }))
    }
    if (url.includes('DHCPBasicCfg')) return res.end(xml({ OBJ_Br0AndDhcpsHosCfg_ID: [dhcp] }))
    res.statusCode = 404
    res.end('nope')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  const driver = zte.create(new RouterHttp('127.0.0.1', { secure: false, port }))
  return { driver, posts, logins: () => logins }
}

const creds = { username: 'admin', password: 'right-pass' }

test('signs in', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
})

test('a wrong password is tried once', async (t) => {
  const r = await fake(t)
  await assert.rejects(r.driver.login({ username: 'admin', password: 'nope' }), { code: 'bad_credentials' })
  assert.equal(r.logins(), 1)
})

test('a locked router gets no password', async (t) => {
  const r = await fake(t, { locked: 55 })
  await assert.rejects(r.driver.login(creds), { code: 'locked', detail: { seconds: 55 } })
  assert.equal(r.logins(), 0)
})

test('lists wireless, wired and blocked devices', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual((await driver.devices()).map((d) => [d.mac, d.hostname, d.band, d.online, d.blocked]), [
    ['AA:BB:CC:DD:EE:01', 'My Phone', '5', true, false],
    ['AA:BB:CC:DD:EE:02', 'pc', 'lan', true, false],
    ['AA:BB:CC:DD:EE:03', 'tv', 'unknown', false, true],
  ])
})

test('a DNS change keeps every other DHCP field', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setLan!({ dns: ['1.1.1.1', '8.8.8.8'] })
  assert.deepEqual(Object.fromEntries(r.posts[0]!), {
    IF_ACTION: 'Apply', _InstID: 'IGD', IPAddr: '10.0.0.138', SubnetMask: '255.255.255.0', ServerEnable: '1', MinAddress: '10.0.0.10',
    MaxAddress: '10.0.0.99', LeaseTime: '86400', DnsServerSource: '0', DNSServer1: '1.1.1.1', DNSServer2: '8.8.8.8', _sessionTOKEN: '42',
  })
})

test('a write the router does not keep is rejected', async (t) => {
  const { driver } = await fake(t, { ignoreWrites: true })
  await driver.login(creds)
  await assert.rejects(driver.setLan!({ dns: ['1.1.1.1'] }), { code: 'rejected' })
})
