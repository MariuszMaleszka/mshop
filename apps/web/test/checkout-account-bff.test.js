import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'
import { placeAccountCheckout } from '../server/utils/checkout-account-bff.js'
import { createCheckoutBinding } from '../server/utils/checkout-binding.js'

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
const checkoutBinding = createCheckoutBinding({
  sessionHash,
  bffInternalSecret: secret,
})
const idempotencyKey = 'checkout-key-account-1'
const orderId = '99999999-9999-4999-8999-999999999999'
const contextChanged = {
  error: {
    code: 'CHECKOUT_CONTEXT_CHANGED',
    message:
      'Checkout session context changed. Refresh checkout and try again.',
    details: [],
  },
}

function request(remoteAddress = '203.0.113.10') {
  return {
    socket: { remoteAddress },
    headers: {},
  }
}

function checkoutBody(overrides = {}) {
  return {
    email: 'buyer@example.com',
    customerType: 'individual',
    paymentMethod: 'cash',
    billing: {
      firstName: 'Anna',
      lastName: 'Nowak',
      street: 'Lipowa',
      buildingNumber: '1',
      postalCode: '00-001',
      city: 'Warszawa',
      countryCode: 'PL',
    },
    ...overrides,
  }
}

function successBody() {
  return {
    data: {
      id: orderId,
      orderNumber: 'ORD-1',
      paymentStatus: 'pending',
      fulfillmentStatus: 'new',
      paymentMethod: 'cash',
      currency: 'PLN',
      netAmount: '12900',
      taxAmount: '0',
      grossAmount: '12900',
    },
    meta: {},
  }
}

function expressError(code, message = 'Safe upstream message', details = []) {
  return {
    error: {
      code,
      message,
      details,
    },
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
    checkoutBinding,
    idempotencyKey,
    allowedOrigin: allowed,
    runtimeConfig: {
      bffInternalSecret: secret,
      public: { apiBase },
    },
    nodeEnv: 'test',
    body: checkoutBody(),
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
  checkoutStatus = 201,
  checkoutBody: upstreamBody = successBody(),
  failCheckout = false,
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

      if (failCheckout) {
        throw new Error('upstream unavailable')
      }

      return Response.json(upstreamBody, { status: checkoutStatus })
    },
  }
}

function checkoutCalls(calls) {
  return calls.filter(
    (call) => call.url.endsWith('/checkout') || call.url.includes('/checkout?'),
  )
}

function assertHidden(body) {
  const visible = JSON.stringify(body)
  assert.equal(visible.includes(accessToken), false)
  assert.equal(visible.includes(refreshToken), false)
  assert.equal(visible.includes(csrfSecret), false)
  assert.equal(visible.includes(sessionId), false)
  assert.equal(visible.includes(sessionHash), false)
  assert.equal(visible.includes(secret), false)
  assert.equal(visible.includes(browserToken), false)
}

function assertContextChanged(result, bridge) {
  assert.equal(result.status, 409)
  assert.deepEqual(result.body, contextChanged)
  assert.equal(checkoutCalls(bridge.calls).length, 0)
  assertHidden(result.body)
  assert.equal(JSON.stringify(result.body).includes(checkoutBinding), false)
}

describe('placeAccountCheckout', () => {
  it('posts with inspect bearer, session hash, csrf, body, and idempotency key', async () => {
    const bridge = transport()
    const result = await placeAccountCheckout({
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

    const calls = checkoutCalls(bridge.calls)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].url, `${apiBase}/checkout`)
    assert.deepEqual(calls[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    })
    assert.equal(Object.hasOwn(calls[0].headers, 'cookie'), false)
    assert.equal(calls[0].headers.authorization.includes(browserToken), false)
    assert.deepEqual(JSON.parse(calls[0].body), checkoutBody())
    assert.equal(result.status, 201)
    assert.deepEqual(result.body, successBody())
    assertHidden(result.body)
  })

  it('rejects a missing checkout binding before Express', async () => {
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({ checkoutBinding: undefined }),
      fetchImpl: bridge.fetch,
    })

    assertContextChanged(result, bridge)
  })

  it('rejects a malformed checkout binding with 409 and no 500', async () => {
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({ checkoutBinding: 'v1.not-valid!!!' }),
      fetchImpl: bridge.fetch,
    })

    assertContextChanged(result, bridge)
  })

  it('rejects a truncated or tampered checkout binding before Express', async () => {
    const truncatedBridge = transport()
    const truncated = await placeAccountCheckout({
      ...input({ checkoutBinding: checkoutBinding.slice(0, -1) }),
      fetchImpl: truncatedBridge.fetch,
    })
    const tamperedBridge = transport()
    const flipped = `${checkoutBinding.slice(0, -1)}${
      checkoutBinding.endsWith('A') ? 'B' : 'A'
    }`
    const tampered = await placeAccountCheckout({
      ...input({ checkoutBinding: flipped }),
      fetchImpl: tamperedBridge.fetch,
    })

    assertContextChanged(truncated, truncatedBridge)
    assertContextChanged(tampered, tamperedBridge)
  })

  it('rejects a binding from session A when the cookie is session B', async () => {
    const otherSessionId = randomBytes(32).toString('base64url')
    const otherBinding = createCheckoutBinding({
      sessionHash: sha256Hex(otherSessionId),
      bffInternalSecret: secret,
    })
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({ checkoutBinding: otherBinding }),
      fetchImpl: bridge.fetch,
    })

    assertContextChanged(result, bridge)
  })

  it('rejects a binding after the same user opens a new session', async () => {
    const newSessionId = randomBytes(32).toString('base64url')
    const staleBinding = checkoutBinding
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({
        cookieHeader: `${cookieName}=${newSessionId}`,
        checkoutBinding: staleBinding,
        request: {
          ...request(),
          headers: { cookie: `${cookieName}=${newSessionId}` },
        },
      }),
      fetchImpl: bridge.fetch,
    })

    assertContextChanged(result, bridge)
  })

  it('accepts the same binding after refresh tokens or CSRF rotation', async () => {
    const rotatedAccess = 'rotated-access-token'
    const rotatedRefresh = 'rotated-refresh-token'
    const rotatedCsrf = randomBytes(32).toString('base64url')
    const bridge = transport({
      inspectBody: {
        status: 'ready',
        userId,
        accessToken: rotatedAccess,
        refreshToken: rotatedRefresh,
        keyVersion: 1,
      },
    })
    const result = await placeAccountCheckout({
      ...input({ csrfToken: rotatedCsrf }),
      fetchImpl: bridge.fetch,
    })
    const calls = checkoutCalls(bridge.calls)

    assert.equal(result.status, 201)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].headers.authorization, `Bearer ${rotatedAccess}`)
    assert.equal(calls[0].headers['x-csrf-token'], rotatedCsrf)
    assert.equal(calls[0].headers['x-mshop-account-session-hash'], sessionHash)
    assertHidden(result.body)
  })

  it('does not skip binding verification when the BFF secret is missing', async () => {
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({
        runtimeConfig: {
          bffInternalSecret: '',
          public: { apiBase },
        },
        readSession: async () => ({
          ok: true,
          userId,
          accessToken,
          refreshToken,
          keyVersion: 1,
        }),
      }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(checkoutCalls(bridge.calls).length, 0)
    assertHidden(result.body)
  })

  it('returns no_account_session when the account cookie is absent', async () => {
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({ cookieHeader: undefined }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'no_account_session' })
    assert.equal(bridge.calls.length, 0)
  })

  it('returns invalid_session for a rejected cookie without guest fallback', async () => {
    const bridge = transport()
    const result = await placeAccountCheckout({
      ...input({ cookieHeader: `${cookieName}=` }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'invalid_session' })
    assert.equal(result.body.code === 'no_account_session', false)
    assert.equal(bridge.calls.length, 0)
  })

  it('maps inspect invalid_session without guest-eligible code', async () => {
    const bridge = transport({
      inspectStatus: 401,
      inspectBody: { code: 'invalid_session' },
    })
    const result = await placeAccountCheckout({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'invalid_session' })
    assert.equal(checkoutCalls(bridge.calls).length, 0)
  })

  it('rejects an invalid origin or referer without reading the session', async () => {
    const bridge = transport()
    const origin = await placeAccountCheckout({
      ...input({ origin: 'https://evil.example' }),
      fetchImpl: bridge.fetch,
    })
    const referer = await placeAccountCheckout({
      ...input({ origin: undefined, referer: 'https://evil.example/checkout' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(origin.status, 403)
    assert.deepEqual(origin.body, { code: 'forbidden' })
    assert.equal(referer.status, 403)
    assert.deepEqual(referer.body, { code: 'forbidden' })
    assert.equal(bridge.calls.length, 0)
  })

  it('rejects missing or malformed csrf without calling Express', async () => {
    const bridge = transport()
    const missing = await placeAccountCheckout({
      ...input({ csrfToken: undefined }),
      fetchImpl: bridge.fetch,
    })
    const malformed = await placeAccountCheckout({
      ...input({ csrfToken: 'not-a-secret' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(missing.status, 403)
    assert.deepEqual(missing.body, { code: 'forbidden' })
    assert.equal(malformed.status, 403)
    assert.deepEqual(malformed.body, { code: 'forbidden' })
    assert.equal(bridge.calls.length, 0)
  })

  it('maps inspect service failures before checkout', async () => {
    const limited = await placeAccountCheckout({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 429,
        inspectBody: { code: 'rate_limited' },
      }).fetch,
    })
    const pending = await placeAccountCheckout({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 503,
        inspectBody: { code: 'session_pending' },
      }).fetch,
    })
    const unavailableBridge = transport({
      inspectStatus: 503,
      inspectBody: { code: 'service_unavailable' },
    })
    const unavailable = await placeAccountCheckout({
      ...input(),
      fetchImpl: unavailableBridge.fetch,
    })

    assert.deepEqual(limited, { status: 429, body: { code: 'rate_limited' } })
    assert.deepEqual(pending, {
      status: 503,
      body: { code: 'session_pending' },
    })
    assert.deepEqual(unavailable, {
      status: 503,
      body: { code: 'unavailable' },
    })
    assert.equal(checkoutCalls(unavailableBridge.calls).length, 0)
  })

  it('forwards Express 201, 400, and 409 envelopes', async () => {
    const ok = await placeAccountCheckout({
      ...input(),
      fetchImpl: transport().fetch,
    })
    const validation = expressError(
      'VALIDATION_ERROR',
      'Invalid request data',
      [
        {
          location: 'header',
          path: 'Idempotency-Key',
          code: 'invalid',
          message: 'Idempotency-Key must be 1 to 255 visible ASCII characters',
        },
      ],
    )
    const validationResult = await placeAccountCheckout({
      ...input(),
      fetchImpl: transport({
        checkoutStatus: 400,
        checkoutBody: validation,
      }).fetch,
    })
    const conflict = expressError(
      'IDEMPOTENCY_KEY_REUSED',
      'Idempotency key was reused with a different request',
    )
    const conflictResult = await placeAccountCheckout({
      ...input(),
      fetchImpl: transport({
        checkoutStatus: 409,
        checkoutBody: conflict,
      }).fetch,
    })

    assert.equal(ok.status, 201)
    assert.deepEqual(ok.body, successBody())
    assert.equal(validationResult.status, 400)
    assert.deepEqual(validationResult.body, validation)
    assert.equal(conflictResult.status, 409)
    assert.deepEqual(conflictResult.body, conflict)
    assertHidden(ok.body)
    assertHidden(validationResult.body)
    assertHidden(conflictResult.body)
  })

  it('maps Express 401, 403, 429, and 503 without leaking secrets', async () => {
    for (const [status, code, upstreamCode] of [
      [401, 'unauthorized', 'UNAUTHORIZED'],
      [403, 'forbidden', 'FORBIDDEN'],
      [429, 'rate_limited', 'RATE_LIMITED'],
      [503, 'unavailable', 'SERVICE_UNAVAILABLE'],
    ]) {
      const bridge = transport({
        checkoutStatus: status,
        checkoutBody: expressError(upstreamCode),
      })
      const result = await placeAccountCheckout({
        ...input(),
        fetchImpl: bridge.fetch,
      })

      assert.equal(result.status, status)
      assert.deepEqual(result.body, { code })
      assert.equal(checkoutCalls(bridge.calls).length, 1)
      assertHidden(result.body)
    }
  })

  it('returns unavailable on transport failure without retry', async () => {
    const bridge = transport({ failCheckout: true })
    const result = await placeAccountCheckout({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(checkoutCalls(bridge.calls).length, 1)
    assertHidden(result.body)
  })

  it('returns unavailable for unexpected Express payloads and bad JSON', async () => {
    const unexpected = await placeAccountCheckout({
      ...input(),
      fetchImpl: transport({
        checkoutStatus: 500,
        checkoutBody: { error: {} },
      }).fetch,
    })
    const calls = []
    const badJson = await placeAccountCheckout({
      ...input(),
      fetchImpl: async (url, options) => {
        calls.push({ url: String(url), method: options.method })
        if (String(url).endsWith('/internal/account-sessions/inspect')) {
          return Response.json(readySession(), { status: 200 })
        }
        return new Response('not-json', {
          status: 201,
          headers: { 'content-type': 'text/plain' },
        })
      },
    })

    assert.equal(unexpected.status, 503)
    assert.deepEqual(unexpected.body, { code: 'unavailable' })
    assert.equal(badJson.status, 503)
    assert.deepEqual(badJson.body, { code: 'unavailable' })
    assert.equal(
      calls.filter((call) => call.url.endsWith('/checkout')).length,
      1,
    )
    assertHidden(unexpected.body)
    assertHidden(badJson.body)
  })

  it('does not invent an Idempotency-Key when the header is absent', async () => {
    const bridge = transport({
      checkoutStatus: 400,
      checkoutBody: expressError('VALIDATION_ERROR', 'Invalid request data', [
        {
          location: 'header',
          path: 'Idempotency-Key',
          code: 'invalid',
          message: 'Idempotency-Key must be 1 to 255 visible ASCII characters',
        },
      ]),
    })
    const result = await placeAccountCheckout({
      ...input({ idempotencyKey: undefined }),
      fetchImpl: bridge.fetch,
    })
    const calls = checkoutCalls(bridge.calls)

    assert.equal(calls.length, 1)
    assert.equal(Object.hasOwn(calls[0].headers, 'idempotency-key'), false)
    assert.equal(result.status, 400)
    assert.equal(result.body.error.code, 'VALIDATION_ERROR')
  })

  it('never forwards a guest cookie or opens guest checkout', async () => {
    const bridge = transport()
    await placeAccountCheckout({
      ...input({
        cookieHeader: `${cookieName}=${sessionId}; shop_guest_session=${guestId}`,
      }),
      fetchImpl: bridge.fetch,
    })
    const absent = await placeAccountCheckout({
      ...input({
        cookieHeader: `shop_guest_session=${guestId}`,
      }),
      fetchImpl: bridge.fetch,
    })
    const calls = checkoutCalls(bridge.calls)

    assert.equal(calls.length, 1)
    assert.equal(Object.hasOwn(calls[0].headers, 'cookie'), false)
    assert.equal(JSON.stringify(calls[0].headers).includes(guestId), false)
    assert.equal(absent.status, 401)
    assert.deepEqual(absent.body, { code: 'no_account_session' })
  })
})
