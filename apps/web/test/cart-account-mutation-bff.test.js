import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'
import { mutateAccountCart } from '../server/utils/cart-account-mutation-bff.js'

const allowed = 'https://shop.example'
const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const csrfSecret = randomBytes(32).toString('base64url')
const accessToken = 'access-token-from-inspect'
const refreshToken = 'refresh-token-from-inspect'
const browserToken = 'browser-bearer-must-not-be-used'
const userId = randomUUID()
const productId = '44444444-4444-4444-8444-444444444444'
const itemId = '66666666-6666-4666-8666-666666666666'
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
    method: 'POST',
    origin: allowed,
    csrfToken: csrfSecret,
    allowedOrigin: allowed,
    runtimeConfig: {
      bffInternalSecret: secret,
      public: { apiBase },
    },
    nodeEnv: 'test',
    body: { productId, quantity: 1 },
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

function cartBody(quantity = 1) {
  return {
    data: {
      currency: 'PLN',
      items: [
        {
          id: itemId,
          product_id: productId,
          name: 'Item',
          price_amount: 12900,
          currency: 'PLN',
          quantity,
        },
      ],
      total_amount: 12900 * quantity,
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

function transport({
  inspectStatus = 200,
  inspectBody = readySession(),
  mutationStatus = 200,
  mutationBody = cartBody(),
  failMutation = false,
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

      if (failMutation) {
        throw new Error('upstream unavailable')
      }

      return Response.json(mutationBody, { status: mutationStatus })
    },
  }
}

function mutationCalls(calls) {
  return calls.filter(
    (call) =>
      call.url.includes('/cart/items') && !call.url.includes('/internal/'),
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

describe('mutateAccountCart', () => {
  it('posts with inspect bearer, session hash, and csrf only', async () => {
    const bridge = transport()
    const result = await mutateAccountCart({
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

    const mutations = mutationCalls(bridge.calls)
    assert.equal(mutations.length, 1)
    assert.equal(mutations[0].method, 'POST')
    assert.equal(mutations[0].url, `${apiBase}/cart/items`)
    assert.deepEqual(mutations[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
      'content-type': 'application/json',
    })
    assert.equal(Object.hasOwn(mutations[0].headers, 'cookie'), false)
    assert.equal(
      mutations[0].headers.authorization.includes(browserToken),
      false,
    )
    assert.deepEqual(JSON.parse(mutations[0].body), {
      productId,
      quantity: 1,
    })
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, cartBody())
    assertHidden(result.body)
  })

  it('patches and deletes with the item id path and no guest cookie', async () => {
    const patchBridge = transport({ mutationBody: cartBody(3) })
    const patched = await mutateAccountCart({
      ...input({
        method: 'PATCH',
        itemId,
        body: { quantity: 3, price_amount: 1 },
        cookieHeader: `${cookieName}=${sessionId}; shop_guest_session=${guestId}`,
      }),
      fetchImpl: patchBridge.fetch,
    })
    const deleteBridge = transport({ mutationBody: cartBody(0) })
    const removed = await mutateAccountCart({
      ...input({
        method: 'DELETE',
        itemId,
        body: undefined,
      }),
      fetchImpl: deleteBridge.fetch,
    })

    const patchCalls = mutationCalls(patchBridge.calls)
    const deleteCalls = mutationCalls(deleteBridge.calls)

    assert.equal(patched.status, 200)
    assert.equal(patchCalls[0].method, 'PATCH')
    assert.equal(patchCalls[0].url, `${apiBase}/cart/items/${itemId}`)
    assert.deepEqual(JSON.parse(patchCalls[0].body), { quantity: 3 })
    assert.equal(Object.hasOwn(patchCalls[0].headers, 'cookie'), false)

    assert.equal(removed.status, 200)
    assert.equal(deleteCalls[0].method, 'DELETE')
    assert.equal(deleteCalls[0].url, `${apiBase}/cart/items/${itemId}`)
    assert.equal(deleteCalls[0].body, undefined)
    assert.equal(Object.hasOwn(deleteCalls[0].headers, 'cookie'), false)
    assert.equal(Object.hasOwn(deleteCalls[0].headers, 'content-type'), false)
  })

  it('returns no_account_session when the account cookie is absent', async () => {
    const bridge = transport()
    const result = await mutateAccountCart({
      ...input({ cookieHeader: undefined }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'no_account_session' })
    assert.equal(bridge.calls.length, 0)
  })

  it('returns invalid_session for a rejected cookie without guest fallback', async () => {
    const bridge = transport()
    const result = await mutateAccountCart({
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
    const result = await mutateAccountCart({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'invalid_session' })
    assert.equal(mutationCalls(bridge.calls).length, 0)
  })

  it('rejects missing or malformed csrf without calling Express', async () => {
    const bridge = transport()
    const missing = await mutateAccountCart({
      ...input({ csrfToken: undefined }),
      fetchImpl: bridge.fetch,
    })
    const malformed = await mutateAccountCart({
      ...input({ csrfToken: 'not-a-secret' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(missing.status, 403)
    assert.deepEqual(missing.body, { code: 'forbidden' })
    assert.equal(malformed.status, 403)
    assert.deepEqual(malformed.body, { code: 'forbidden' })
    assert.equal(mutationCalls(bridge.calls).length, 0)
  })

  it('rejects an invalid origin or referer without calling Express', async () => {
    const bridge = transport()
    const origin = await mutateAccountCart({
      ...input({ origin: 'https://evil.example' }),
      fetchImpl: bridge.fetch,
    })
    const referer = await mutateAccountCart({
      ...input({ origin: undefined, referer: 'https://evil.example/cart' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(origin.status, 403)
    assert.deepEqual(origin.body, { code: 'forbidden' })
    assert.equal(referer.status, 403)
    assert.deepEqual(referer.body, { code: 'forbidden' })
    assert.equal(mutationCalls(bridge.calls).length, 0)
  })

  it('rejects invalid body and item id before Express', async () => {
    const bridge = transport()
    const badBody = await mutateAccountCart({
      ...input({ body: { productId: 'nope', quantity: 0 } }),
      fetchImpl: bridge.fetch,
    })
    const badId = await mutateAccountCart({
      ...input({ method: 'DELETE', itemId: 'not-uuid', body: undefined }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(badBody.status, 400)
    assert.equal(badBody.body.error.code, 'VALIDATION_ERROR')
    assert.equal(badId.status, 400)
    assert.equal(badId.body.error.code, 'VALIDATION_ERROR')
    assert.equal(mutationCalls(bridge.calls).length, 0)
  })

  it('forwards Express validation and not-found envelopes', async () => {
    const validation = expressError(
      'VALIDATION_ERROR',
      'Invalid request data',
      [
        {
          location: 'body',
          path: 'quantity',
          code: 'too_big',
          message: 'Too big',
        },
      ],
    )
    const notFound = expressError('NOT_FOUND', 'Resource not found')
    const validationResult = await mutateAccountCart({
      ...input(),
      fetchImpl: transport({
        mutationStatus: 400,
        mutationBody: validation,
      }).fetch,
    })
    const missing = await mutateAccountCart({
      ...input({ method: 'DELETE', itemId, body: undefined }),
      fetchImpl: transport({
        mutationStatus: 404,
        mutationBody: notFound,
      }).fetch,
    })

    assert.equal(validationResult.status, 400)
    assert.deepEqual(validationResult.body, validation)
    assert.equal(missing.status, 404)
    assert.deepEqual(missing.body, notFound)
    assertHidden(validationResult.body)
    assertHidden(missing.body)
  })

  it('maps Express 401, 403, 429, and 503 without leaking secrets', async () => {
    for (const [status, code, upstreamCode] of [
      [401, 'unauthorized', 'UNAUTHORIZED'],
      [403, 'forbidden', 'FORBIDDEN'],
      [429, 'rate_limited', 'RATE_LIMITED'],
      [503, 'unavailable', 'SERVICE_UNAVAILABLE'],
    ]) {
      const bridge = transport({
        mutationStatus: status,
        mutationBody: expressError(upstreamCode),
      })
      const result = await mutateAccountCart({
        ...input(),
        fetchImpl: bridge.fetch,
      })

      assert.equal(result.status, status)
      assert.deepEqual(result.body, { code })
      assert.equal(mutationCalls(bridge.calls).length, 1)
      assertHidden(result.body)
    }
  })

  it('maps inspect rate_limited and session_pending before mutation', async () => {
    const limited = await mutateAccountCart({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 429,
        inspectBody: { code: 'rate_limited' },
      }).fetch,
    })
    const pending = await mutateAccountCart({
      ...input(),
      fetchImpl: transport({
        inspectStatus: 503,
        inspectBody: { code: 'session_pending' },
      }).fetch,
    })

    assert.deepEqual(limited, { status: 429, body: { code: 'rate_limited' } })
    assert.deepEqual(pending, {
      status: 503,
      body: { code: 'session_pending' },
    })
  })

  it('returns unavailable on transport failure without retry', async () => {
    const bridge = transport({ failMutation: true })
    const result = await mutateAccountCart({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(mutationCalls(bridge.calls).length, 1)
    assertHidden(result.body)
  })

  it('returns unavailable for unexpected Express payloads', async () => {
    const result = await mutateAccountCart({
      ...input(),
      fetchImpl: transport({
        mutationStatus: 500,
        mutationBody: { error: {} },
      }).fetch,
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assertHidden(result.body)
  })
})
