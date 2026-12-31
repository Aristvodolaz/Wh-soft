const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { createHmac } = require('node:crypto')
const ts = require('typescript')

function loadTs(relative) {
  const filename = path.resolve(__dirname, '..', relative)
  const source = fs.readFileSync(filename, 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  loaded._compile(compiled, filename)
  return loaded.exports
}

const { validAdminCredentials } = loadTs('lib/admin-auth.ts')
const { parseLead } = loadTs('lib/leads.ts')

test('admin export requires token and fresh TOTP', () => {
  const token = 'A'.repeat(40)
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const now = 1_700_000_000_000
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)))
  const digest = createHmac('sha1', Buffer.from('12345678901234567890')).update(counter).digest()
  const index = digest.at(-1) & 15
  const code = String((digest.readUInt32BE(index) & 0x7fffffff) % 1_000_000).padStart(6, '0')
  assert.equal(validAdminCredentials(`Bearer ${token}`, code, token, secret, now), true)
  assert.equal(validAdminCredentials(`Bearer ${token}`, code, token, secret, now + 90_000), false)
  assert.equal(validAdminCredentials(`Bearer ${token}x`, code, token, secret, now), false)
  assert.equal(validAdminCredentials(`Bearer ${token}`, null, token, secret, now), false)
  assert.equal(validAdminCredentials(`Bearer ${token}`, code, token, 'invalid', now), false)
  assert.equal(validAdminCredentials('Bearer change_me_to_a_strong_secret_key', code, 'change_me_to_a_strong_secret_key', secret, now), false)
})

test('lead input rejects malformed bodies and excessive email', () => {
  assert.equal(parseLead(null).ok, false)
  assert.equal(parseLead([]).ok, false)
  assert.equal(parseLead({ email: `${'a'.repeat(255)}@example.com` }).ok, false)
  assert.equal(parseLead({ email: 'bad' }).ok, false)
  const result = parseLead({ email: 'A@example.com', name: 'A\u0000B' })
  assert.equal(result.ok, true)
  assert.equal(result.lead.name, 'A B')
})
