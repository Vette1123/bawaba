import assert from 'node:assert/strict'
import test from 'node:test'
import { redact, redactPage } from '../server/redact.ts'

test('hides passwords and account names in data, keeps finding keys', () => {
  assert.deepEqual(
    redact({ key: 'wps:1', ssid: 'Home', password: 'hunter22', wan: { username: 'x', ip: '10.0.0.1' }, list: [{ wpsPin: '12345670' }], pwdLength: 8 }),
    { key: 'wps:1', ssid: 'Home', password: '[hidden]', wan: { username: '[hidden]', ip: '10.0.0.1' }, list: [{ wpsPin: '[hidden]' }], pwdLength: 8 })
})

test('masks by the field names a page declares', () => {
  const out = redactPage(`function stWlan(domain,name,PreSharedKey,channel){} var a=new Array(new stWlan("InternetGatewayDevice.1","Home","s3cretpass","11"),null);`)
  assert.ok(!out.includes('s3cretpass'))
  assert.ok(out.includes('"Home"') && out.includes('"11"'))
})

test('masks everything uncertain when a page does not name its fields', () => {
  const out = redactPage(`var a=new stPpp("InternetGatewayDevice.1","02123456@tedata","pw,with)\\"odd","1","10.0.0.1");var b='keep';`)
  assert.ok(!/02123456|odd/.test(out), out)
  assert.ok(out.includes('"10.0.0.1"') && out.includes(`var b='keep'`))
})

test('masks variables, JSON, password inputs, email-like accounts and known secrets in any encoding', () => {
  const out = redactPage(`var wpaPsk = 'abcd1234'; {"password":"topsecret"} <input type="password" value="inputpw"> user@provider.net my\\x2dpass1 my-pass1`, ['my-pass1'])
  for (const s of ['abcd1234', 'topsecret', 'inputpw', 'user@provider.net', 'my-pass1', 'my\\x2dpass1']) assert.ok(!out.includes(s), `${s} leaked: ${out}`)
})
