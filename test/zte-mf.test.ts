import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import { RouterHttp, type Reply } from '../server/drivers/http.ts'
import { zteMf } from '../server/drivers/zte-mf.ts'

const h = (a: 'md5' | 'sha256', s: string) => createHash(a).update(s).digest('hex')
const SHA = (s: string) => h('sha256', s).toUpperCase()
const b64 = (s: string) => Buffer.from(s).toString('base64')

async function fake(t: TestContext, opts: { version?: string; legacy?: boolean; ignoreWrites?: boolean; busy?: boolean } = {}) {
  const version = opts.version ?? 'BD_VDFEGMF286RV1.0.0B05'
  const hex = (s: string) => Buffer.from(s, 'utf16le').swap16().toString('hex')
  const state: Record<string, unknown> = {
    psw_fail_num_str: '5', login_lock_time: '-1', ACL_mode: '0', wifi_mac_black_list: '', wifi_hostname_black_list: '',
    station_list: [{ mac_addr: 'aa:bb:cc:dd:ee:01', ip_addr: '192.168.0.2', hostname: 'phone' }],
    lan_station_list: [{ mac_addr: 'aa:bb:cc:dd:ee:02', ip_addr: '192.168.0.3', hostname: '--' }],
    network_type: 'ENDC', wan_active_band: 'LTE BAND 3', nr5g_action_band: 'n78', lte_rsrp: '-97', lte_snr: '8.5', signalbar: '4',
    NoForwarding: '0', SSID1: 'home', AuthMode: 'WPA2PSK', HideSSID: '0', WPAPSK1_encode: b64('oldpass12'), MAX_Access_num: '32', EncrypType: 'CCMP', RadioOff: '1',
    lan_ipaddr: '192.168.0.1', lan_netmask: '255.255.255.0', dhcpEnabled: '1', dhcpStart: '192.168.0.100', dhcpEnd: '192.168.0.200', dhcpLease_hour: '24',
    PortMapEnable: '0', PortForwardEnable: '0', upnpEnabled: '0', ppp_status: 'ppp_connected', net_select: 'NETWORK_auto',
    modem_main_state: 'modem_init_complete', simcard_roam: 'Home', monthly_rx_bytes: '1000',
  }
  const posts: URLSearchParams[] = []
  let session = false
  let logins = 0
  let rd = 0
  const ld = 'ABCDEF0123456789'
  const hashAd = /MC88[89]/.test(version) ? (s: string) => SHA(s) : (s: string) => h('md5', s)
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const url = new URL(req.url!, 'http://x')
    const send = (v: unknown) => res.end(JSON.stringify(v))
    if (!String(req.headers.referer).includes('127.0.0.1')) return send({ result: 'failure' })
    if (req.method === 'POST') {
      const f = new URLSearchParams(body)
      const id = f.get('goformId')!
      const ad = () => f.get('AD') === hashAd(hashAd(version) + `rd${rd}`)
      if (id === 'LOGIN' || id === 'LOGIN_MULTI_USER') {
        logins++
        if (opts.busy) return send({ result: '2' })
        const want = opts.legacy ? b64('right-pass') : SHA(SHA('right-pass') + ld)
        session = f.get('password') === want
        if (session) return send({ result: '0' })
        state.psw_fail_num_str = String(Number(state.psw_fail_num_str) - 1)
        if (state.psw_fail_num_str === '0') state.login_lock_time = '300'
        return send({ result: '3' })
      }
      if (!session || !ad()) return send({ result: 'failure' })
      rd++
      posts.push(f)
      if (opts.ignoreWrites) return send({ result: 'success' })
      const g = (k: string) => f.get(k)!
      if (id === 'SET_WIFI_SSID1_SETTINGS') Object.assign(state, { SSID1: g('ssid'), WPAPSK1_encode: g('passphrase'), HideSSID: g('broadcastSsidEnabled') })
      if (id === 'DHCP_SETTING') Object.assign(state, { dhcpStart: g('dhcpStart'), dhcpEnd: g('dhcpEnd'), dhcpLease_hour: g('dhcpLease') })
      if (id === 'ADD_PORT_MAP') Object.assign(state, { PortMapEnable: '1', PortMapRules_0: [g('ip_address'), g('fromPort'), g('toPort'), '3', g('comment')].join(',') })
      if (id === 'DEL_PORT_MAP') state.PortMapRules_0 = ''
      if (id === 'UPNP_SETTING') state.upnpEnabled = g('upnp_setting_option')
      if (id === 'SET_BEARER_PREFERENCE') state.net_select = g('BearerPreference')
      return send({ result: 'success' })
    }
    const cmds = url.searchParams.get('cmd')!.split(',')
    if (cmds[0] === 'sms_data_total') {
      return send({ messages: [
        { id: '1', number: 'WE', content: hex('مرحبا'), tag: '1', date: '26,12,24,10,00,00,+2' },
        { id: '2', number: '010', content: hex('sent'), tag: '2', date: '26,12,25,10,00,00,+2' },
      ] })
    }
    const out: Record<string, unknown> = {}
    for (const c of cmds) {
      if (c === 'wa_inner_version') out[c] = version
      else if (c === 'RD') out[c] = `rd${rd}`
      else if (c === 'LD') out[c] = opts.legacy ? '' : ld
      else if (c === 'loginfo') out[c] = session ? 'ok' : ''
      else if (c === 'psw_fail_num_str' || c === 'login_lock_time') out[c] = state[c]
      else out[c] = session ? state[c] ?? '' : ''
    }
    send(out)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  const driver = zteMf.create(new RouterHttp('127.0.0.1', { secure: false, port }))
  return { driver, posts, state, logins: () => logins, expire: () => { session = false } }
}

const admin = { username: 'admin', password: 'right-pass' }

const later = (t: TestContext) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  return () => t.mock.timers.tick(121_000)
}

test('signs in, reads, and signs in again once after expiry', async (t) => {
  const wait = later(t)
  const f = await fake(t)
  await f.driver.login(admin)
  assert.equal(f.posts.length, 0)
  wait()
  f.expire()
  const devices = await f.driver.devices()
  assert.equal(f.logins(), 2)
  assert.deepEqual(devices.map((d) => [d.mac, d.band, d.hostname]), [['AA:BB:CC:DD:EE:01', 'unknown', 'phone'], ['AA:BB:CC:DD:EE:02', 'lan', '']])
  assert.equal((await f.driver.info()).model, 'MF286R')
  const line = await f.driver.line!()
  assert.deepEqual([line.mode, line.band, line.rsrpDbm, line.sinrDb, line.bars], ['5G', 'B3+n78', -97, 8.5, 4])
  assert.equal((await f.driver.wan!()).connected, true)
  assert.equal((await f.driver.mobile!()).monthRxBytes, 1000)
  assert.deepEqual(await f.driver.messages!(), [{ id: '1', from: 'WE', text: 'مرحبا', at: Date.UTC(2026, 11, 24, 8), unread: true }])
})

test('older firmware takes a base64 password', async (t) => {
  const f = await fake(t, { legacy: true })
  await f.driver.login(admin)
  assert.equal(f.logins(), 1)
})

test('wrong password counts down, then locks without further tries', async (t) => {
  const f = await fake(t)
  const bad = { username: 'admin', password: 'nope' }
  await assert.rejects(f.driver.login(bad), { code: 'bad_credentials', detail: { attemptsLeft: 4 } })
  for (let i = 0; i < 3; i++) await assert.rejects(f.driver.login(bad), { code: 'bad_credentials' })
  await assert.rejects(f.driver.login(bad), { code: 'locked', detail: { seconds: 300 } })
  await assert.rejects(f.driver.login(admin), { code: 'locked' })
  assert.equal(f.logins(), 5)
})

test('another signed-in admin is session_busy', async (t) => {
  const f = await fake(t, { busy: true })
  await assert.rejects(f.driver.login(admin), { code: 'session_busy' })
})

for (const version of ['BD_VDFEGMF286RV1.0.0B05', 'STD_EG_MC888V1.0.0B03']) {
  test(`writes are accepted and read back (${version})`, async (t) => {
    const f = await fake(t, { version })
    const d = f.driver
    await d.login(admin)
    await d.setWifi!('main', { ssid: 'new name' })
    assert.equal(f.state.WPAPSK1_encode, b64('oldpass12'))
    await d.setLan!({ rangeStart: '192.168.0.50' })
    assert.equal((await d.lan!()).rangeStart, '192.168.0.50')
    await d.addForward!({ name: 'web', enabled: true, protocol: 'TCP/UDP', externalStart: 8080, externalEnd: 8080, internalIp: '192.168.0.2', internalPort: 80 })
    const [rule] = await d.forwards!()
    assert.equal(rule!.internalPort, 80)
    await d.removeForward!(rule!.id)
    assert.deepEqual(await d.forwards!(), [])
    await d.setToggle!('upnp', '1')
    await d.reboot!()
    assert.equal(f.posts.at(-1)!.get('goformId'), 'REBOOT_DEVICE')
  })
}

test('network choice uses the names of the generation', async (t) => {
  const f = await fake(t)
  await f.driver.login(admin)
  await f.driver.setNetwork!('4G')
  assert.equal(f.state.net_select, 'Only_LTE')
})

test('a write that does not stick is rejected', async (t) => {
  const f = await fake(t, { ignoreWrites: true })
  await f.driver.login(admin)
  await assert.rejects(f.driver.setToggle!('upnp', '1'), { code: 'rejected' })
})

test('detect tells the goform routers from everything else', async () => {
  const reply = (text: string, status = 200): Reply => ({ status, headers: {}, text, raw: Buffer.from(text) })
  const page = reply('<html><script data-main="js/main" src="js/lib/require.js"></script></html>')
  assert.equal(await zteMf.detect(page, async () => reply('{"wa_inner_version":"CR_ORGEGMF293NV1.0.0B02"}')), 'MF293N')
  assert.equal(await zteMf.detect(page, async () => reply('{"wa_inner_version":"MC801AV1.0.0B16"}')), 'MC801A')
  assert.equal(await zteMf.detect(page, async () => reply('{"wa_inner_version":"UFI_CLONE_1.0"}')), null)
  assert.equal(await zteMf.detect(reply('<title>ZXHN H188A</title>'), async () => reply('{"wa_inner_version":"MF286"}')), null)
  assert.equal(await zteMf.detect(reply('<title>TP-Link</title>'), async () => reply('not found', 404)), null)
})

test('never writes or reports a block list whose modes have no source', async (t) => {
  const f = await fake(t)
  await f.driver.login(admin)
  Object.assign(f.state, { ACL_mode: '2', wifi_mac_black_list: 'aa:bb:cc:dd:ee:01;' })
  assert.equal(f.driver.setBlocked, undefined)
  assert.equal((await f.driver.devices()).some((d) => d.blocked), false)
})

test('a saved password refused without a counted miss means busy', async (t) => {
  const f = await fake(t, { busy: true })
  await assert.rejects(f.driver.login({ ...admin, known: true }), { code: 'session_busy' })
  const g = await fake(t)
  g.state.psw_fail_num_str = '5'
  await assert.rejects(g.driver.login({ username: 'admin', password: 'nope', known: true }), { code: 'bad_credentials' })
})

test('a session lost right after signing in is not taken back', async (t) => {
  const wait = later(t)
  const f = await fake(t)
  await f.driver.login(admin)
  f.expire()
  await assert.rejects(f.driver.devices(), { code: 'session_busy' })
  assert.equal(f.logins(), 1)
  wait()
  await f.driver.devices()
  assert.equal(f.logins(), 2)
})

test('never posts a form with blanks or a range outside the network', async (t) => {
  const f = await fake(t)
  await f.driver.login(admin)
  f.state.NoForwarding = ''
  await assert.rejects(f.driver.setWifi!('main', { ssid: 'x' }), { code: 'unsupported' })
  Object.assign(f.state, { NoForwarding: '0', EncrypType: 'SOMETHING' })
  await assert.rejects(f.driver.setWifi!('main', { ssid: 'x' }), { code: 'unsupported' })
  await assert.rejects(f.driver.setLan!({ rangeStart: '10.0.0.2' }), { code: 'invalid' })
  await assert.rejects(f.driver.setLan!({ rangeStart: '192.168.0.201' }), { code: 'invalid' })
  f.state.lan_netmask = ''
  await assert.rejects(f.driver.setLan!({ leaseSec: 3600 }), { code: 'unsupported' })
  assert.equal(f.posts.length, 0)
})

test('switching the guest network leaves the radio off', async (t) => {
  const f = await fake(t)
  await f.driver.login(admin)
  Object.assign(f.state, { RadioOff: '0', m_SSID: 'guest', m_ssid_enable: '1' })
  await assert.rejects(f.driver.setWifi!('guest', { enabled: true }), { code: 'rejected' })
  assert.equal(f.posts[0]!.get('wifiEnabled'), '0')
})
