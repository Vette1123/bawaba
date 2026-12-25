import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.BAWABA_DATA = mkdtempSync(join(tmpdir(), 'bawaba-'))
const { certificate } = await import('../server/phone.ts')

test('a Mac whose name is longer than a certificate title still gets a certificate for that name', () => {
  const name = `${'a-very-long-computer-name-'.repeat(3).slice(0, 63)}.local`
  const cert = new X509Certificate(certificate('192.168.1.2', name).cert)
  assert.equal(cert.checkHost(name), name)
  assert.equal(cert.checkIP('192.168.1.2'), '192.168.1.2')
})
