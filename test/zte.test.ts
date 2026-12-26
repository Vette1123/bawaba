import assert from 'node:assert/strict'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { zte, type Zte } from '../server/drivers/zte.ts'
import { comesBack } from './comes-back.ts'
import { fakeH168n, LIBRARY, sha, TIMEOUT, xml } from './fake-zte.ts'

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

test('a router that was away or restarted is signed in to again', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  await comesBack(driver, [{ text: '<input id="Frm_Username">' }, { text: '<input id="Frm_Username">' }])
})

// ---- a ZXHN H168N V3.1

async function h168n(t: TestContext) {
  const { s, server } = fakeH168n()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  const open = () => zte.create(new RouterHttp('127.0.0.1', { secure: false, port }))
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  return { s, open, driver: open() }
}

test('H168N: the model is read from a title written in codes', async (t) => {
  const { driver } = await h168n(t)
  const landing = await (driver as Zte).http.request('/')
  assert.equal(await zte.detect(landing, async () => null), 'ZXHN H168N V3.1')
})

test('H168N: the word SessionTimeout in a page of its own does not sign Bawaba out', async (t) => {
  const { s, driver } = await h168n(t)
  await driver.login(creds)
  assert.equal((await driver.devices()).length, 1)
  assert.equal((await driver.info()).model, 'ZXHN H168N V3.1')
  assert.equal(s.logins, 1)
})

test('H168N: a page this model does not open is no reason to refuse the sign-in', async (t) => {
  const { s, driver } = await h168n(t)
  s.lacks = 'Localnet_LocalnetStatusAd'
  await driver.login(creds)
  assert.equal((await driver.info()).model, 'ZXHN H168N V3.1')
  assert.equal(s.logins, 1)
})

test('H168N: a session the router ended is opened again, without asking', async (t) => {
  const { s, driver } = await h168n(t)
  await driver.login(creds)
  s.seat = ''
  assert.equal((await driver.devices()).length, 1)
  assert.equal(s.logins, 2)
})

test('H168N: a router that went away during the new sign-in is signed in to when it is back', async (t) => {
  const { s, driver } = await h168n(t)
  await driver.login(creds)
  s.seat = ''
  s.leaves = true
  await assert.rejects(driver.devices(), { code: 'unreachable' })
  s.away = false
  assert.equal((await driver.devices()).length, 1)
})

test('H168N: with someone else in the one seat, Bawaba asks every two minutes and then comes back', async (t) => {
  const { s, driver } = await h168n(t)
  await driver.login(creds)
  s.seat = 'someone'
  for (let i = 0; i < 5; i++) await assert.rejects(driver.devices(), { code: 'session_busy' })
  assert.equal(s.logins, 2)
  s.seat = ''
  t.mock.timers.tick(121_000)
  assert.equal((await driver.devices()).length, 1)
})

test('H168N: a page this router does not have is not an ended session', async (t) => {
  const { s, driver } = await h168n(t)
  await driver.login(creds)
  await assert.rejects(driver.line!(), { code: 'unsupported' })
  assert.equal((await driver.devices()).length, 1)
  assert.equal(s.logins, 1)
})

test('H168N: a password changed on the router is sent once, and not again', async (t) => {
  const { s, driver } = await h168n(t)
  await driver.login(creds)
  s.seat = ''
  s.password = 'new-pass'
  await assert.rejects(driver.devices(), { code: 'bad_credentials' })
  await assert.rejects(driver.devices(), { code: 'expired' })
  assert.equal(s.logins, 2)
})

test('H168N: another page of its own after the password is not a sign-in', async (t) => {
  const { s, open } = await h168n(t)
  s.seat = 'someone'
  await assert.rejects(open().login(creds), { code: 'session_busy' })
  s.seat = ''
  s.extra = '<span>Administrator is configuring the device! Please try again later!</span>'
  await assert.rejects(open().login(creds), { code: 'session_busy' })
  s.extra = '<input type="password" id="NewPassword"><input id="Btn_cancel">'
  await assert.rejects(open().login(creds), { code: 'rejected', detail: { why: 'own_page' } })
})

test('H168N: a refusal without a reason is not held against the password', async (t) => {
  const { s, driver } = await h168n(t)
  s.silent = true
  s.password = 'other'
  await assert.rejects(driver.login(creds), { code: 'bad_credentials', detail: { counted: false } })
})

test('H168N: signing out frees the seat, and an ended session is left alone', async (t) => {
  const { s, open } = await h168n(t)
  const a = open()
  await a.login(creds)
  await a.logout()
  assert.deepEqual([s.seat, s.logoffs], ['', 1])
  const b = open()
  await b.login(creds)
  s.seat = 'someone'
  await b.logout()
  assert.equal(s.logoffs, 1)
})

test('H168N: closed without signing out, Bawaba comes back to its own seat', async (t) => {
  const { s, open } = await h168n(t)
  const before = open()
  await before.login(creds)
  const saved = { ...creds, session: before.session!() }
  const typed = open()
  await assert.rejects(typed.login(saved), { code: 'session_busy' }, 'a password that was typed is checked by the router')
  const after = open()
  await after.login({ ...saved, known: true })
  assert.equal((await after.devices()).length, 1)
  assert.equal(s.logins, 2, 'the password was not needed again')
  // The router let go of that session meanwhile: a new one, and the old one is not tried again.
  s.seat = ''
  const later = open()
  await later.login({ ...saved, known: true })
  assert.equal((await later.devices()).length, 1)
  assert.equal(s.logins, 3)
  assert.notEqual(later.session!(), saved.session)
})

test('H168N: someone else in the seat is left alone, also by a session from before', async (t) => {
  const { s, open } = await h168n(t)
  const before = open()
  await before.login(creds)
  s.seat = 'someone'
  await assert.rejects(open().login({ ...creds, session: before.session!(), known: true }), { code: 'session_busy' })
  assert.equal(s.seat, 'someone')
})

test('an older model gets no token its form does not ask for', async (t) => {
  const { s, driver } = await h168n(t)
  s.old = true
  await driver.login(creds)
  assert.equal((await driver.devices()).length, 1)
})

test('the newer interface: someone else in the seat, and a session that ended', async (t) => {
  let seat = '', logins = 0, count = 0
  const taken = new Set<string>()
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const q = new URL(req.url!, 'http://router').searchParams
    let sid = req.headers.cookie?.match(/SID=(\w+)/)?.[1] ?? ''
    if (!sid) res.setHeader('Set-Cookie', `SID=${sid = `s${++count}`}; path=/`)
    if (q.get('_tag') === 'login_token') return res.end('<ajax_response_xml_root>123</ajax_response_xml_root>')
    if (q.get('_tag') === 'login_entry') {
      if (req.method === 'GET') return res.end('{"sess_token":"t1","lockingTime":-1}')
      logins++
      if (new URLSearchParams(body).get('Password') !== sha('right-pass123')) return res.end('{"loginErrMsg":"Username or password is error."}')
      if (seat) taken.add(sid)
      else seat = sid
      return res.end('{"sess_token":"t2","login_need_refresh":true}')
    }
    if (!q.has('_type')) {
      if (sid === seat) return res.end('<html>main</html>')
      return res.end(taken.has(sid) ? 'Warning! Another user is configuring the device! <input type="radio" name="preempt_sessid">' : '<input id="Frm_Username">')
    }
    if (sid !== seat) return res.end(TIMEOUT)
    if (q.get('_type') === 'menuView') return res.end(`${LIBRARY}<div>page</div>`)
    res.end(xml({ OBJ_ACCESSDEV_ID: [{ MACAddress: 'aa:bb:cc:dd:ee:01', IPAddress: '192.168.1.11', HostName: 'phone', AliasName: 'SSID1' }] }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  const driver = zte.create(new RouterHttp('127.0.0.1', { secure: false, port }))
  seat = 'someone'
  await assert.rejects(driver.login(creds), { code: 'session_busy' })
  seat = ''
  await driver.login(creds)
  assert.equal((await driver.devices()).length, 1)
  assert.equal(logins, 2)
  seat = ''
  assert.equal((await driver.devices()).length, 1)
  assert.equal(logins, 3)
})
