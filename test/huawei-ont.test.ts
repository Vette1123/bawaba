import assert from 'node:assert/strict'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import { RouterHttp } from '../server/drivers/http.ts'
import { huaweiOnt } from '../server/drivers/huawei-ont.ts'

const PHONE = 'AA:BB:CC:DD:EE:01'
const obj = (ctor: string, ...args: (string | number)[]) => `new ${ctor}(${args.map((a) => JSON.stringify(String(a))).join(',')}),`

async function fake(t: TestContext, opts: { lockLeft?: number; fails?: number } = {}) {
  const filter: string[][] = []
  const policers: number[] = []
  const rules: { policer: string; src: string; dst: string }[] = []
  const writes: { url: URL; form: URLSearchParams; issued: string }[] = []
  const tokens = new Map<string, string>()
  let enabled = '0'
  let logins = 0
  let n = 0
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const url = new URL(req.url!, 'http://x')
    const f = new URLSearchParams(body)
    const path = url.pathname.slice(1)
    const signedIn = /sid=abc/.test(req.headers.cookie ?? '')
    if (path === '') return res.end(`var LockLeftTime = '${opts.lockLeft ?? 0}'; var errloginlockNum = '3'; var LoginTimes = '${opts.fails ?? 0}';`)
    if (path === 'asp/GetRandCount.asp') return res.end('\uFEFFfeedface')
    if (path === 'login.cgi') {
      logins++
      if (f.get('PassWord') === Buffer.from('right-pass').toString('base64') && f.get('x.X_HW_Token') === 'feedface') {
        res.setHeader('Set-Cookie', 'Cookie=sid=abc:Language:english:id=1;path=/')
      }
      return res.end('')
    }
    if (!signedIn) { res.statusCode = 403; return res.end('') }
    if (path.endsWith('.cgi')) {
      const page = url.searchParams.get('RequestFile')!
      writes.push({ url, form: f, issued: tokens.get(page)! })
      if (f.get('x.X_HW_Token') !== tokens.get(page)) { res.statusCode = 403; return res.end('') }
      tokens.delete(page)
      const x = url.searchParams.get('x') ?? ''
      if (path.endsWith('add.cgi') && x.endsWith('WLANMacFilter')) filter.push([`rule${++n}`, f.get('x.SSIDName')!, f.get('x.DeviceName')!, f.get('x.SourceMACAddress')!])
      if (f.has('x.WlanMacFilterRight')) enabled = f.get('x.WlanMacFilterRight')!
      if (f.has('y.PeakRate')) policers.push(Number(f.get('y.PeakRate')))
      if (f.has('x.ClassPolicer')) rules.push({ policer: f.get('x.ClassPolicer')!, src: f.get('x.SourceMACAddress')!, dst: f.get('x.DestMACAddress')! })
      return res.end('ok')
    }
    const token = (++n).toString(16).padStart(32, '0')
    tokens.set(path, token)
    const hidden = `<input type="hidden" id="hwonttoken" value="${token}">`
    if (path.endsWith('GetLanUserDevInfo.asp')) {
      return res.end(obj('USERDevice', 'd1', '192.168.100.2', PHONE.toLowerCase(), 'SSID5', '', '', 'Online', '', '', 'phone')
        + obj('USERDeviceNew', 'd2', '192.168.100.3', 'aa:bb:cc:dd:ee:02', 'LAN1', '', '', 'Offline', '', '', '--'))
    }
    if (path.endsWith('getassociateddeviceinfo.asp')) {
      return res.end(obj('stAssociatedDevice', 'IGD.LANDevice.1.WLANConfiguration.5.AssociatedDevice.1', PHONE, '60', '-', '866', '-48'))
    }
    if (path.endsWith('wlanmacfilter.asp')) return res.end(`var enableFilter = '${enabled}'; var Mode = '0'; ${filter.map((r) => obj('stMacFilter', ...r)).join('')}${hidden}`)
    if (path.endsWith('macfilter.asp')) return res.end(`var enableFilter = '0'; var Mode = '0';${hidden}`)
    if (path.endsWith('qosconfig.asp')) {
      return res.end(obj('QosSmartEnableInfo', 'q', '1', '5000', '40000')
        + policers.map((p, i) => obj('QosSmartRateItem', `IGD.QueueManagement.Policer.${i + 1}`, '', p, '1')).join('')
        + rules.map((r, i) => obj('QosSmartItem', `rule.${i}`, ...Array(15).fill(''), r.policer, r.src, r.dst)).join('') + hidden)
    }
    if (path.endsWith('dslinfo.asp')) {
      return res.end('function DSLInfo(domain, Status, UpCurrRate, DownCurrRate, UpMaxRate, DownMaxRate, UpNoiseMargin, DownNoiseMargin, UpAttenuation, DownAttenuation){}'
        + obj('DSLInfo', 'd', 'Up', '4999', '39999', '6000', '52000', '11.5', '9', '20', '31'))
    }
    res.statusCode = 404
    res.end('')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  const driver = huaweiOnt.create(new RouterHttp('127.0.0.1', { secure: false, port }))
  return { driver, writes, logins: () => logins }
}

const creds = { username: 'admin', password: 'right-pass' }

test('signs in', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  assert.equal(r.logins(), 1)
})

test('a wrong password is tried once and reports the attempts left', async (t) => {
  const r = await fake(t, { fails: 1 })
  await assert.rejects(r.driver.login({ username: 'admin', password: 'nope' }), { code: 'bad_credentials', detail: { attemptsLeft: 2 } })
  assert.equal(r.logins(), 1)
})

test('a locked router gets no password', async (t) => {
  const r = await fake(t, { lockLeft: 55 })
  await assert.rejects(r.driver.login(creds), { code: 'locked', detail: { seconds: 55 } })
  assert.equal(r.logins(), 0)
})

test('lists devices with band, signal and name', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual((await driver.devices()).map((d) => [d.mac, d.hostname, d.band, d.online, d.blocked, d.rssiDbm, d.linkMbps]), [
    [PHONE, 'phone', '5', true, false, -48, 866],
    ['AA:BB:CC:DD:EE:02', '', 'lan', false, false, undefined, undefined],
  ])
})

test('reads the DSL line', async (t) => {
  const { driver } = await fake(t)
  await driver.login(creds)
  assert.deepEqual(await driver.line!(), {
    kind: 'dsl', up: true, upKbps: 4999, downKbps: 39999, maxUpKbps: 6000, maxDownKbps: 52000,
    snrUpDb: 11.5, snrDownDb: 9, attenuationUpDb: 20, attenuationDownDb: 31,
  })
})

test('blocking a Wi-Fi device sends each write with that page\'s fresh token', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setBlocked!(PHONE, true, 'My <phone>')
  assert.deepEqual(r.writes.map((w) => [w.url.pathname.split('/').pop(), w.form.get('x.SSIDName'), w.form.get('x.DeviceName')]), [
    ['add.cgi', 'SSID-1', 'My phone'], ['add.cgi', 'SSID-5', 'My phone'], ['set.cgi', null, null],
  ])
  for (const w of r.writes) assert.equal(w.form.get('x.X_HW_Token'), w.issued)
  assert.equal(new Set(r.writes.map((w) => w.issued)).size, 3)
})

test('limiting a device sends each write with the page token', async (t) => {
  const r = await fake(t)
  await r.driver.login(creds)
  await r.driver.setLimit!(PHONE, { downMbps: 5 })
  assert.deepEqual(r.writes.map((w) => w.form.get('y.PeakRate') ?? w.form.get('x.DestMACAddress')), ['5000000', PHONE])
  for (const w of r.writes) assert.equal(w.form.get('x.X_HW_Token'), w.issued)
  assert.equal((await r.driver.devices())[0]!.limitDownMbps, 5)
})
