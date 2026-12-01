import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  loadOrder,
  orderErrorMessage,
  orderLoadMode,
  readOrder,
} from '../app/composables/use-order.js'
import { loadAccountOrderFromBff } from '../app/modules/orders/account-order-client.js'
import { resetGuestSession } from '../app/composables/use-guest-session.js'

const origin = 'http://localhost:3000'
const orderId = randomUUID()
const accessToken = 'access-token-must-not-leak'
const sessionHash = 'a'.repeat(64)

const sessionOk = {
  data: { data: { authenticated: false }, meta: {} },
  error: null,
  status: 200,
}

const guestOrder = {
  data: {
    data: {
      id: orderId,
      orderNumber: 'G-1',
      paymentStatus: 'pending',
      fulfillmentStatus: 'new',
      paymentMethod: 'cash',
      currency: 'PLN',
      netAmount: '100',
      taxAmount: '0',
      grossAmount: '100',
      items: [{ name: 'Guest', quantity: 1 }],
    },
    meta: {},
  },
  error: null,
  status: 200,
}

const accountOrder = {
  data: {
    id: orderId,
    orderNumber: 'A-1',
    paymentStatus: 'pending',
    fulfillmentStatus: 'new',
    paymentMethod: 'cash',
    currency: 'PLN',
    netAmount: '12900',
    taxAmount: '0',
    grossAmount: '12900',
    items: [
      {
        name: 'Account item',
        quantity: 1,
        unitGrossAmount: '12900',
        lineGrossAmount: '12900',
        currency: 'PLN',
      },
    ],
  },
  meta: {},
}

function json(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body === undefined ? '' : JSON.stringify(body)
    },
  }
}

describe('account order client and useOrder load router', () => {
  it('loads account order from the Nuxt BFF without a bearer', async () => {
    const calls = []
    const loaded = await loadAccountOrderFromBff(origin, orderId, {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return json(200, accountOrder)
      },
    })

    assert.equal(loaded.mode, 'account')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${origin}/api/v1/orders/${orderId}`)
    assert.equal(calls[0].init.method, 'GET')
    assert.equal(calls[0].init.credentials, 'include')
    assert.equal(headerValue(calls[0].init, 'authorization'), null)
    assert.equal(
      headerValue(calls[0].init, 'x-mshop-account-session-hash'),
      null,
    )
    assert.equal(readOrder(loaded.result).orderNumber, 'A-1')
    assert.equal(JSON.stringify(loaded).includes(accessToken), false)
    assert.equal(JSON.stringify(loaded).includes(sessionHash), false)
  })

  it('routes loadOrder to account BFF and preserves page data shape', async () => {
    resetGuestSession()
    const guestCalls = []
    const loaded = await loadOrder(
      async (path) => {
        guestCalls.push(path)
        return guestOrder
      },
      orderId,
      {
        origin,
        fetch: async () => json(200, accountOrder),
      },
    )

    assert.equal(orderLoadMode(loaded), 'account')
    assert.equal(loaded.error, null)
    assert.equal(readOrder(loaded).id, orderId)
    assert.equal(readOrder(loaded).items[0].name, 'Account item')
    assert.deepEqual(guestCalls, [])
  })

  it('uses guest Express only for no_account_session', async () => {
    resetGuestSession()
    const guestCalls = []
    const loaded = await loadOrder(
      async (path) => {
        guestCalls.push(path)
        if (path === '/session/guest') {
          return sessionOk
        }
        return guestOrder
      },
      orderId,
      {
        origin,
        fetch: async () => json(401, { code: 'no_account_session' }),
      },
    )

    assert.equal(orderLoadMode(loaded), 'guest')
    assert.equal(readOrder(loaded).orderNumber, 'G-1')
    assert.equal(guestCalls.includes(`/orders/${orderId}`), true)
  })

  it('does not guest-fallback for invalid_session, 403, 429, or 503', async () => {
    resetGuestSession()

    for (const [status, body] of [
      [401, { code: 'invalid_session' }],
      [403, { code: 'forbidden' }],
      [429, { code: 'rate_limited' }],
      [503, { code: 'session_pending' }],
      [503, { code: 'unavailable' }],
    ]) {
      const guestCalls = []
      const loaded = await loadOrder(
        async (path) => {
          guestCalls.push(path)
          return guestOrder
        },
        orderId,
        {
          origin,
          fetch: async () => json(status, body),
        },
      )

      assert.equal(orderLoadMode(loaded), 'unavailable')
      assert.equal(loaded.error != null, true)
      assert.deepEqual(guestCalls, [])
    }
  })

  it('does not guest-fallback on transport errors', async () => {
    resetGuestSession()
    const guestCalls = []
    const loaded = await loadOrder(
      async (path) => {
        guestCalls.push(path)
        return guestOrder
      },
      orderId,
      {
        origin,
        fetch: async () => {
          throw new Error('offline')
        },
      },
    )

    assert.equal(orderLoadMode(loaded), 'unavailable')
    assert.equal(loaded.status, 503)
    assert.deepEqual(guestCalls, [])
  })

  it('keeps guest-only load when origin is omitted', async () => {
    resetGuestSession()
    const loaded = await loadOrder(async (path) => {
      if (path === '/session/guest') {
        return sessionOk
      }
      return guestOrder
    }, orderId)

    assert.equal(orderLoadMode(loaded), 'guest')
    assert.equal(readOrder(loaded).orderNumber, 'G-1')
  })

  it('describes account session errors for the UI without leaking ownership', () => {
    assert.match(
      orderErrorMessage({
        error: { code: 'INVALID_SESSION' },
        status: 401,
      }),
      /INVALID_SESSION/,
    )
    assert.match(
      orderErrorMessage({ error: { code: 'FORBIDDEN' }, status: 403 }),
      /FORBIDDEN/,
    )
    assert.match(
      orderErrorMessage({ error: { code: 'RATE_LIMITED' }, status: 429 }),
      /RATE_LIMITED/,
    )
    assert.match(
      orderErrorMessage({
        error: { code: 'SESSION_PENDING' },
        status: 503,
      }),
      /SESSION_PENDING/,
    )
    assert.match(
      orderErrorMessage({
        error: { code: 'SERVICE_UNAVAILABLE' },
        status: 503,
      }),
      /SERVICE_UNAVAILABLE/,
    )
    assert.match(
      orderErrorMessage({ error: { code: 'NOT_FOUND' }, status: 404 }),
      /niedostępne/,
    )
  })
})

function headerValue(init, name) {
  const headers = init?.headers
  if (!headers) {
    return null
  }

  if (headers instanceof Headers) {
    return headers.get(name)
  }

  const expected = String(name).toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === expected) {
      return value
    }
  }

  return null
}
