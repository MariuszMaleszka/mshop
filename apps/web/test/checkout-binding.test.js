import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import {
  createCheckoutBinding,
  isCheckoutBindingValue,
  verifyCheckoutBinding,
} from '../server/utils/checkout-binding.js'

const BINDING_FORMAT = /^v1\.[A-Za-z0-9_-]{43}$/
const sessionId = randomBytes(32).toString('base64url')
const sessionHash = sha256Hex(sessionId)
const secret = randomBytes(32).toString('base64')
const otherSecret = randomBytes(32).toString('base64')
const otherHash = sha256Hex(randomBytes(32).toString('base64url'))

describe('createCheckoutBinding', () => {
  it('returns v1. plus 43-char base64url for valid inputs', () => {
    const binding = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })

    assert.match(binding, BINDING_FORMAT)
    assert.equal(binding.includes('='), false)
    assert.equal(binding.includes(sessionHash), false)
    assert.equal(binding.includes(secret), false)
    assert.equal(binding.includes(sessionId), false)
  })

  it('is stable for the same sessionHash and secret', () => {
    const first = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })
    const second = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })

    assert.equal(first, second)
  })

  it('changes when sessionHash changes', () => {
    const a = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })
    const b = createCheckoutBinding({
      sessionHash: otherHash,
      bffInternalSecret: secret,
    })

    assert.notEqual(a, b)
  })

  it('changes when the secret changes', () => {
    const a = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })
    const b = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: otherSecret,
    })

    assert.notEqual(a, b)
  })

  it('depends only on sessionHash and secret, not CSRF or access tokens', () => {
    const withoutExtras = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })
    const withNoise = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
      csrfSecret: randomBytes(32).toString('base64url'),
      accessToken: 'rotated-access-token',
      refreshToken: 'rotated-refresh-token',
    })

    assert.equal(withoutExtras, withNoise)
  })

  it('matches the documented HKDF-style double HMAC algorithm', () => {
    const decoded = Buffer.from(secret, 'base64')
    const derivedKey = createHmac('sha256', decoded)
      .update('mshop:checkout-binding:v1', 'utf8')
      .digest()
    const expected =
      'v1.' +
      createHmac('sha256', derivedKey)
        .update('checkout-bind|' + sessionHash, 'utf8')
        .digest('base64url')

    assert.equal(
      createCheckoutBinding({ sessionHash, bffInternalSecret: secret }),
      expected,
    )
  })

  it('returns null for missing or invalid secret without a fallback key', () => {
    assert.equal(
      createCheckoutBinding({ sessionHash, bffInternalSecret: '' }),
      null,
    )
    assert.equal(
      createCheckoutBinding({ sessionHash, bffInternalSecret: undefined }),
      null,
    )
    assert.equal(
      createCheckoutBinding({
        sessionHash,
        bffInternalSecret: 'not-a-canonical-secret',
      }),
      null,
    )
    assert.equal(
      createCheckoutBinding({
        sessionHash,
        bffInternalSecret: Buffer.alloc(32).toString('base64').slice(0, -1),
      }),
      null,
    )
  })

  it('returns null for invalid sessionHash', () => {
    assert.equal(
      createCheckoutBinding({
        sessionHash: 'not-a-hash',
        bffInternalSecret: secret,
      }),
      null,
    )
    assert.equal(
      createCheckoutBinding({
        sessionHash: sessionHash.toUpperCase(),
        bffInternalSecret: secret,
      }),
      null,
    )
  })

  it('verifies matching bindings and rejects mismatches without leaking', () => {
    const expected = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: secret,
    })

    assert.equal(isCheckoutBindingValue(expected), true)
    assert.equal(isCheckoutBindingValue('v1.short'), false)
    assert.deepEqual(
      verifyCheckoutBinding({
        presented: expected,
        sessionHash,
        bffInternalSecret: secret,
      }),
      { ok: true },
    )
    assert.deepEqual(
      verifyCheckoutBinding({
        presented: undefined,
        sessionHash,
        bffInternalSecret: secret,
      }),
      { ok: false, reason: 'context_changed' },
    )
    assert.deepEqual(
      verifyCheckoutBinding({
        presented: expected,
        sessionHash: otherHash,
        bffInternalSecret: secret,
      }),
      { ok: false, reason: 'context_changed' },
    )
    assert.deepEqual(
      verifyCheckoutBinding({
        presented: expected,
        sessionHash,
        bffInternalSecret: '',
      }),
      { ok: false, reason: 'unavailable' },
    )
  })
})
