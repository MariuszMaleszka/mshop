import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'
import { mergeGuestCart } from '../server/utils/cart-merge-bff.js'

const allowed = 'https://shop.example'
const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const csrfSecret = randomBytes(32).toString('base64url')
const accessToken = 'access-token-from-inspect'
const refreshToken = 'refresh-token-from-inspect'
const browserToken = 'browser-bearer-must-not-be-used'
const userId = randomUUID()
const guestId = randomBytes(32).toString('hex')
const apiBase = 'http://127.0.0.1:3001/api/v1'
const cookieName = accountSessionCookieName('test')
const sessionHash = sha256Hex(sessionId)

function request(remoteAddress = '203.0.113.10') {
  return {
    socket: { remoteAddress },
    headers: {},
  }
}

function input(overrides = {}) {
  const {
    cookieHeader: overrideCookieHeader,
    request: overrideRequest,
    ...rest
  } = overrides
  const cookieHeader = Object.hasOwn(overrides, 'cookieHeader')
    ? overrideCookieHeader
    : `${cookieName}=${sessionId}`
  const req = overrideRequest ?? request()

  if (
    typeof cookieHeader === 'string' &&
    cookieHeader.length > 0 &&
    req.headers.cookie == null
  ) {
    req.headers.cookie = cookieHeader
  }

  return {
    origin: allowed,
    csrfToken: csrfSecret,
    allowedOrigin: allowed,
    runtimeConfig: {
      bffInternalSecret: secret,
      public: { apiBase },
    },
    nodeEnv: 'test',
    ...rest,
    cookieHeader,
    request: req,
  }
}

function readySession() {
  return {
    status: 'ready',
    userId,
    accessToken,
    refreshToken,
    keyVersion: 1,
  }
}

function transport({
  inspectStatus = 200,
  inspectBody = readySession(),
  mergeStatus = 200,
  mergeBody = { data: { id: 'cart-1', items: [] }, meta: {} },
  failMerge = false,
} = {}) {
  const calls = []

  return {
    calls,
    async fetch(url, options) {
      calls.push({
        url: String(url),
        method: options.method,
        headers: options.headers,
        body: options.body,
      })

      if (String(url).endsWith('/internal/account-sessions/inspect')) {
        return Response.json(inspectBody, { status: inspectStatus })
      }

      if (failMerge) {
        throw new Error('upstream unavailable')
      }

      return Response.json(mergeBody, { status: mergeStatus })
    },
  }
}

function mergeCalls(calls) {
  return calls.filter((call) => call.url.endsWith('/cart/merge'))
}

function assertHidden(body) {
  const visible = JSON.stringify(body)
  assert.equal(visible.includes(accessToken), false)
  assert.equal(visible.includes(refreshToken), false)
  assert.equal(visible.includes(csrfSecret), false)
  assert.equal(visible.includes(sessionId), false)
  assert.equal(visible.includes(sessionHash), false)
  assert.equal(visible.includes(guestId), false)
  assert.equal(visible.includes(secret), false)
  assert.equal(visible.includes(browserToken), false)
}

describe('mergeGuestCart', () => {
  it('forwards inspect bearer, session hash, csrf, and guest cookie only', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input({
        cookieHeader: `${cookieName}=${sessionId}; shop_guest_session=${guestId}; other=leak`,
        request: {
          ...request(),
          headers: {
            cookie: `${cookieName}=${sessionId}; shop_guest_session=${guestId}`,
            authorization: `Bearer ${browserToken}`,
          },
        },
      }),
      fetchImpl: bridge.fetch,
    })

    const merges = mergeCalls(bridge.calls)
    assert.equal(merges.length, 1)
    assert.equal(merges[0].method, 'POST')
    assert.equal(merges[0].url, `${apiBase}/cart/merge`)
    assert.deepEqual(merges[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
      cookie: `shop_guest_session=${guestId}`,
    })
    assert.equal(Object.hasOwn(merges[0].headers, 'authorization'), true)
    assert.equal(merges[0].headers.authorization.includes(browserToken), false)
    assert.equal(String(merges[0].headers.cookie).includes(cookieName), false)
    assert.equal(String(merges[0].headers.cookie).includes('other='), false)
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { code: 'processed' })
    assertHidden(result.body)
  })

  it('returns skipped when Express succeeds without a guest cookie', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    const merges = mergeCalls(bridge.calls)
    assert.equal(merges.length, 1)
    assert.equal(Object.hasOwn(merges[0].headers, 'cookie'), false)
    assert.deepEqual(merges[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
    })
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { code: 'skipped' })
  })

  it('does not forward an invalid guest cookie', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input({
        cookieHeader: `${cookieName}=${sessionId}; shop_guest_session=not-hex`,
      }),
      fetchImpl: bridge.fetch,
    })

    const merges = mergeCalls(bridge.calls)
    assert.equal(Object.hasOwn(merges[0].headers, 'cookie'), false)
    assert.deepEqual(result.body, { code: 'skipped' })
  })

  it('does not forward a duplicated guest cookie', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input({
        cookieHeader: `${cookieName}=${sessionId}; shop_guest_session=${guestId}; shop_guest_session=${guestId}`,
      }),
      fetchImpl: bridge.fetch,
    })

    const merges = mergeCalls(bridge.calls)
    assert.equal(Object.hasOwn(merges[0].headers, 'cookie'), false)
    assert.deepEqual(result.body, { code: 'skipped' })
  })

  it('rejects an invalid origin without calling Express merge', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input({ origin: 'https://evil.example' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { code: 'forbidden' })
    assert.equal(mergeCalls(bridge.calls).length, 0)
  })

  it('returns 401 when the account session cookie is absent', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input({ cookieHeader: undefined }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'unauthorized' })
    assert.equal(bridge.calls.length, 0)
  })

  it('rejects missing or malformed csrf without calling Express', async () => {
    const bridge = transport()
    const missing = await mergeGuestCart({
      ...input({ csrfToken: undefined }),
      fetchImpl: bridge.fetch,
    })
    const malformed = await mergeGuestCart({
      ...input({ csrfToken: 'not-a-secret' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(missing.status, 403)
    assert.deepEqual(missing.body, { code: 'forbidden' })
    assert.equal(malformed.status, 403)
    assert.deepEqual(malformed.body, { code: 'forbidden' })
    assert.equal(mergeCalls(bridge.calls).length, 0)
  })

  it('maps inspect 401, pending, and unavailable before merge', async () => {
    const unauthorized = await mergeGuestCart({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 401,
        inspectBody: { code: 'invalid_session' },
      }).fetch,
    })
    const pending = await mergeGuestCart({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 503,
        inspectBody: { code: 'session_pending' },
      }).fetch,
    })
    const unavailable = await mergeGuestCart({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 503,
        inspectBody: { code: 'service_unavailable' },
      }).fetch,
    })

    assert.equal(unauthorized.status, 401)
    assert.deepEqual(unauthorized.body, { code: 'invalid_session' })
    assert.equal(pending.status, 503)
    assert.deepEqual(pending.body, { code: 'session_pending' })
    assert.equal(unavailable.status, 503)
    assert.deepEqual(unavailable.body, { code: 'unavailable' })
  })

  it('maps Express 401, 403, 429, and 503 without leaking secrets', async () => {
    for (const [status, code] of [
      [401, 'unauthorized'],
      [403, 'forbidden'],
      [429, 'rate_limited'],
      [503, 'unavailable'],
    ]) {
      const bridge = transport({
        mergeStatus: status,
        mergeBody: { error: {} },
      })
      const result = await mergeGuestCart({
        ...input({
          cookieHeader: `${cookieName}=${sessionId}; shop_guest_session=${guestId}`,
        }),
        fetchImpl: bridge.fetch,
      })

      assert.equal(result.status, status)
      assert.deepEqual(result.body, { code })
      assert.equal(mergeCalls(bridge.calls).length, 1)
      assertHidden(result.body)
    }
  })

  it('returns failed for unexpected Express status and unavailable on transport errors', async () => {
    const unexpected = await mergeGuestCart({
      ...input(),
      fetchImpl: transport({ mergeStatus: 500, mergeBody: { error: {} } })
        .fetch,
    })
    const transportError = await mergeGuestCart({
      ...input(),
      fetchImpl: transport({ failMerge: true }).fetch,
    })

    assert.equal(unexpected.status, 503)
    assert.deepEqual(unexpected.body, { code: 'failed' })
    assert.equal(transportError.status, 503)
    assert.deepEqual(transportError.body, { code: 'unavailable' })
    assertHidden(unexpected.body)
    assertHidden(transportError.body)
  })

  it('ignores body credentials and still uses inspect bearer', async () => {
    const bridge = transport()
    const result = await mergeGuestCart({
      ...input({
        request: {
          ...request(),
          headers: {
            authorization: `Bearer ${browserToken}`,
          },
          body: {
            userId: 'attacker',
            sessionHash: '0'.repeat(64),
            authorization: `Bearer ${browserToken}`,
          },
        },
      }),
      fetchImpl: bridge.fetch,
    })

    const merges = mergeCalls(bridge.calls)
    assert.equal(merges.length, 1)
    assert.equal(merges[0].headers.authorization, `Bearer ${accessToken}`)
    assert.equal(merges[0].headers['x-mshop-account-session-hash'], sessionHash)
    assert.equal(merges[0].body, undefined)
    assert.deepEqual(result.body, { code: 'skipped' })
  })
})
