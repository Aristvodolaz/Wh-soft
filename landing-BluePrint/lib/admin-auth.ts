import { createHmac, timingSafeEqual } from 'crypto'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function decodeBase32(value: string): Buffer | null {
  const clean = value.replace(/=+$/, '').toUpperCase()
  if (!clean || /[^A-Z2-7]/.test(clean)) return null
  let bits = 0
  let accumulator = 0
  const bytes: number[] = []
  for (const char of clean) {
    accumulator = (accumulator << 5) | ALPHABET.indexOf(char)
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((accumulator >>> bits) & 255)
    }
  }
  return Buffer.from(bytes)
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function validAdminCredentials(
  authorization: string | null,
  code: string | null,
  token: string,
  totpSecret: string,
  now = Date.now(),
): boolean {
  const secret = decodeBase32(totpSecret)
  if (!token || token.length < 32 || token.startsWith('change_me') || !secret || secret.length < 20 || !code || !/^\d{6}$/.test(code)) return false
  if (!constantTimeEqual(authorization ?? '', `Bearer ${token}`)) return false
  const step = Math.floor(now / 30_000)
  for (const offset of [-1, 0, 1]) {
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(step + offset))
    const digest = createHmac('sha1', secret).update(counter).digest()
    const index = digest[digest.length - 1] & 15
    const number = (digest.readUInt32BE(index) & 0x7fffffff) % 1_000_000
    if (constantTimeEqual(code, String(number).padStart(6, '0'))) return true
  }
  return false
}
