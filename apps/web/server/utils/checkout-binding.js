import { createHmac, timingSafeEqual } from 'node:crypto'

const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/
const SESSION_HASH = /^[0-9a-f]{64}$/
const BINDING_VALUE = /^v1\.[A-Za-z0-9_-]{43}$/
const BINDING_PREFIX = 'v1.'
const DERIVE_INFO = 'mshop:checkout-binding:v1'
const BIND_PREFIX = 'checkout-bind|'

/**
 * Opaque checkout binding for the browser. Derived from sessionHash and the
 * Nuxt BFF internal secret. Not an auth credential; never logs inputs.
 *
 * @returns {string|null} `v1.` + 43-char base64url HMAC, or null when inputs
 *   are missing/invalid (no fallback key).
 */
export function createCheckoutBinding({ sessionHash, bffInternalSecret } = {}) {
  if (typeof sessionHash !== 'string' || !SESSION_HASH.test(sessionHash)) {
    return null
  }

  const secret = decodeBffSecret(bffInternalSecret)

  if (!secret) {
    return null
  }

  const derivedKey = createHmac('sha256', secret)
    .update(DERIVE_INFO, 'utf8')
    .digest()

  const mac = createHmac('sha256', derivedKey)
    .update(BIND_PREFIX + sessionHash, 'utf8')
    .digest('base64url')

  if (typeof mac !== 'string' || mac.length !== 43 || mac.includes('=')) {
    return null
  }

  return BINDING_PREFIX + mac
}

/**
 * Strict public binding format: `v1.` + 43 unpadded base64url characters.
 */
export function isCheckoutBindingValue(value) {
  return typeof value === 'string' && BINDING_VALUE.test(value)
}

/**
 * Compare a presented binding to the expected value for the current session.
 * Missing/invalid secret → unavailable. Bad/missing/mismatched presentation →
 * context_changed. Never logs inputs.
 *
 * @returns {{ ok: true } | { ok: false, reason: 'unavailable' | 'context_changed' }}
 */
export function verifyCheckoutBinding({
  presented,
  sessionHash,
  bffInternalSecret,
} = {}) {
  const expected = createCheckoutBinding({ sessionHash, bffInternalSecret })

  if (!expected) {
    return { ok: false, reason: 'unavailable' }
  }

  if (!isCheckoutBindingValue(presented) || !isCheckoutBindingValue(expected)) {
    return { ok: false, reason: 'context_changed' }
  }

  const left = Buffer.from(presented, 'utf8')
  const right = Buffer.from(expected, 'utf8')

  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, reason: 'context_changed' }
  }

  return { ok: true }
}

function decodeBffSecret(value) {
  if (typeof value !== 'string' || !KEY_PATTERN.test(value)) {
    return null
  }

  const decoded = Buffer.from(value, 'base64')

  if (decoded.length !== 32 || decoded.toString('base64') !== value) {
    return null
  }

  return decoded
}
