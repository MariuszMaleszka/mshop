import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { placeAccountCheckoutFromBff } from '../app/modules/checkout/account-checkout-client.js'

const origin = 'https://shop.example'
const csrfSecret = randomBytes(32).toString('base64url')
const checkoutBinding = `v1.${'C'.repeat(43)}`
const idempotencyKey = 'checkout-client-key-1'
const orderId = randomUUID()
const browserToken = 'browser-bearer-must-not-be-used'

function checkoutBody() {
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

function input(overrides = {}) {
  return {
    body: checkoutBody(),
    csrfSecret,
    checkoutBinding,
    idempotencyKey,
    ...overrides,
  }
}

describe('placeAccountCheckoutFromBff', () => {
  it('posts body with csrf, checkout binding, and idempotency key', async () => {
    const calls = []
    const result = await placeAccountCheckoutFromBff(origin, {
      ...input(),
      async fetch(url, options) {
        calls.push({
          url: String(url),
          method: options.method,
          headers: options.headers,
          body: options.body,
          credentials: options.credentials,
        })
        return Response.json(successBody(), { status: 201 })
      },
    })

    assert.equal(result.mode, 'account')
    assert.equal(result.result.status, 201)
    assert.equal(result.result.data.data.id, orderId)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${origin}/api/v1/checkout`)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].credentials, 'include')
    assert.deepEqual(calls[0].headers, {
      'X-CSRF-Token': csrfSecret,
      'Idempotency-Key': idempotencyKey,
      'X-Mshop-Checkout-Binding': checkoutBinding,
      'content-type': 'application/json',
    })
    assert.equal(Object.hasOwn(calls[0].headers, 'authorization'), false)
    assert.equal(Object.hasOwn(calls[0].headers, 'cookie'), false)
    assert.equal(JSON.stringify(calls[0].headers).includes(browserToken), false)
    assert.deepEqual(JSON.parse(calls[0].body), checkoutBody())
  })

  it('blocks the POST when checkout binding is missing or malformed', async () => {
    for (const binding of [undefined, '', 'v1.short', 'not-a-binding']) {
      let calls = 0
      const result = await placeAccountCheckoutFromBff(origin, {
        ...input({ checkoutBinding: binding }),
        async fetch() {
          calls += 1
          return Response.json(successBody(), { status: 201 })
        },
      })

      assert.equal(result.mode, 'unavailable')
      assert.equal(result.result.error.code, 'CHECKOUT_CONTEXT_CHANGED')
      assert.equal(result.result.status, 409)
      assert.equal(calls, 0)
    }
  })

  it('maps 409 CHECKOUT_CONTEXT_CHANGED without treating it as SERVICE_UNAVAILABLE', async () => {
    const conflict = {
      error: {
        code: 'CHECKOUT_CONTEXT_CHANGED',
        message:
          'Checkout session context changed. Refresh checkout and try again.',
        details: [],
      },
    }
    const result = await placeAccountCheckoutFromBff(origin, {
      ...input(),
      async fetch() {
        return Response.json(conflict, { status: 409 })
      },
    })

    assert.equal(result.mode, 'account')
    assert.equal(result.result.status, 409)
    assert.equal(result.result.error.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.notEqual(result.result.error.code, 'SERVICE_UNAVAILABLE')
  })

  it('maps BFF code failures without guest mode', async () => {
    for (const [status, code, mapped] of [
      [401, 'invalid_session', 'INVALID_SESSION'],
      [401, 'no_account_session', 'INVALID_SESSION'],
      [403, 'forbidden', 'FORBIDDEN'],
      [429, 'rate_limited', 'RATE_LIMITED'],
      [503, 'session_pending', 'SESSION_PENDING'],
      [503, 'unavailable', 'SERVICE_UNAVAILABLE'],
    ]) {
      const calls = []
      const result = await placeAccountCheckoutFromBff(origin, {
        ...input(),
        async fetch(url, options) {
          calls.push(options)
          return Response.json({ code }, { status })
        },
      })

      assert.equal(result.mode, 'unavailable')
      assert.equal(result.result.error.code, mapped)
      assert.equal(result.result.status, status === 401 ? 401 : status)
      assert.equal(calls.length, 1)
    }
  })

  it('forwards Express 400 and 409 envelopes', async () => {
    const conflict = {
      error: {
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Idempotency key was reused',
        details: [],
      },
    }
    const result = await placeAccountCheckoutFromBff(origin, {
      ...input(),
      async fetch() {
        return Response.json(conflict, { status: 409 })
      },
    })

    assert.equal(result.mode, 'account')
    assert.equal(result.result.status, 409)
    assert.equal(result.result.error.code, 'IDEMPOTENCY_KEY_REUSED')
  })

  it('returns NETWORK_ERROR on transport failure without retry', async () => {
    let calls = 0
    const result = await placeAccountCheckoutFromBff(origin, {
      ...input(),
      async fetch() {
        calls += 1
        throw new Error('offline')
      },
    })

    assert.equal(result.mode, 'unavailable')
    assert.equal(result.result.error.code, 'NETWORK_ERROR')
    assert.equal(result.result.status, 0)
    assert.equal(calls, 1)
  })

  it('rejects missing csrf without calling fetch', async () => {
    let calls = 0
    const result = await placeAccountCheckoutFromBff(origin, {
      ...input({ csrfSecret: undefined }),
      async fetch() {
        calls += 1
        return Response.json(successBody(), { status: 201 })
      },
    })

    assert.equal(result.mode, 'unavailable')
    assert.equal(result.result.error.code, 'FORBIDDEN')
    assert.equal(calls, 0)
  })
})
