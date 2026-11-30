import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { beforeEach, describe, it } from 'node:test'
import {
  clearAllCsrfMemory,
  rememberSessionCsrf,
} from '../app/modules/account-login/csrf-memory.js'
import { resetAccountSessionCsrfEnsureForTests } from '../app/modules/account-login/ensure-session-csrf.js'
import {
  addCartItem,
  cartLoadMode,
  isCartUnavailable,
  readCart,
  removeCartItem,
  updateCartItem,
} from '../app/composables/use-cart.js'
import { resetGuestSession } from '../app/composables/use-guest-session.js'

const origin = 'http://localhost:3000'
const csrfSecret = randomBytes(32).toString('base64url')
const nextCsrf = randomBytes(32).toString('base64url')
const productId = '44444444-4444-4444-8444-444444444444'
const itemId = '66666666-6666-4666-8666-666666666666'
const accessToken = 'access-token-must-not-leak'
const sessionHash = 'a'.repeat(64)

const sessionOk = {
  data: { data: { authenticated: false }, meta: {} },
  error: null,
  status: 200,
}

const guestCart = {
  data: {
    data: {
      currency: 'PLN',
      items: [{ id: 'g1', product_id: productId, quantity: 1 }],
      total_amount: 1,
    },
    meta: {},
  },
  error: null,
  status: 200,
}

const accountCart = {
  data: {
    currency: 'PLN',
    items: [{ id: itemId, product_id: productId, quantity: 2 }],
    total_amount: 2,
  },
  meta: {},
}

const emptyAccountCart = {
  data: {
    currency: 'PLN',
    items: [],
    total_amount: 0,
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

function guestRequest(calls) {
  return async (path, options = {}) => {
    calls.push({
      path,
      method: options.method ?? 'GET',
      body: options.body ?? null,
      headers: options.headers ?? null,
    })
    return path === '/session/guest' ? sessionOk : guestCart
  }
}

describe('account cart mutation client', () => {
  beforeEach(() => {
    resetGuestSession()
    resetAccountSessionCsrfEnsureForTests()
    clearAllCsrfMemory()
  })

  it('keeps guest POST/PATCH/DELETE when origin is omitted', async () => {
    const calls = []
    const request = guestRequest(calls)
    const notifies = []

    await addCartItem(request, productId, 1, {
      notify: () => {
        notifies.push('add')
      },
    })
    await updateCartItem(request, itemId, 2, {
      notify: () => {
        notifies.push('update')
      },
    })
    await removeCartItem(request, itemId, {
      notify: () => {
        notifies.push('remove')
      },
    })

    assert.deepEqual(
      calls.filter((call) => call.path.startsWith('/cart')),
      [
        {
          path: '/cart/items',
          method: 'POST',
          body: { productId, quantity: 1 },
          headers: null,
        },
        {
          path: `/cart/items/${itemId}`,
          method: 'PATCH',
          body: { quantity: 2 },
          headers: null,
        },
        {
          path: `/cart/items/${itemId}`,
          method: 'DELETE',
          body: null,
          headers: null,
        },
      ],
    )
    assert.deepEqual(notifies, ['add', 'update', 'remove'])
  })

  it('uses guest Express when BFF reports no_account_session', async () => {
    const expressCalls = []
    const bffCalls = []
    const request = guestRequest(expressCalls)

    const added = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {},
      fetch: async (url, init) => {
        bffCalls.push({ url: String(url), method: init.method })
        return json(401, { code: 'no_account_session' })
      },
    })

    assert.equal(cartLoadMode(added), 'guest')
    assert.deepEqual(readCart(added).items[0].id, 'g1')
    assert.equal(
      bffCalls.some((call) => call.url === `${origin}/api/v1/cart`),
      true,
    )
    assert.equal(
      expressCalls.some((call) => call.path === '/cart/items'),
      true,
    )
    assert.equal(
      expressCalls.every(
        (call) =>
          call.headers == null ||
          (!headerHas(call.headers, 'authorization') &&
            !headerHas(call.headers, 'x-csrf-token') &&
            !headerHas(call.headers, 'x-mshop-account-session-hash')),
      ),
      true,
    )
  })

  it('mutates through account BFF when CSRF is already in memory', async () => {
    rememberSessionCsrf(csrfSecret)
    const expressCalls = []
    const bffCalls = []
    const notifies = []
    const request = guestRequest(expressCalls)

    const added = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {
        notifies.push('ok')
      },
      fetch: async (url, init) => {
        bffCalls.push({
          url: String(url),
          method: init.method,
          headers: init.headers,
          body: init.body,
        })
        return json(200, accountCart)
      },
    })

    assert.equal(cartLoadMode(added), 'account')
    assert.deepEqual(readCart(added).items[0].id, itemId)
    assert.equal(expressCalls.length, 0)
    assert.equal(bffCalls.length, 1)
    assert.equal(bffCalls[0].url, `${origin}/api/v1/cart/items`)
    assert.equal(bffCalls[0].method, 'POST')
    assert.equal(headerValue(bffCalls[0].headers, 'x-csrf-token'), csrfSecret)
    assert.equal(headerValue(bffCalls[0].headers, 'authorization'), null)
    assert.equal(
      headerValue(bffCalls[0].headers, 'x-mshop-account-session-hash'),
      null,
    )
    assert.deepEqual(JSON.parse(bffCalls[0].body), { productId, quantity: 1 })
    assert.deepEqual(notifies, ['ok'])
    assert.equal(JSON.stringify(added).includes(accessToken), false)
    assert.equal(JSON.stringify(added).includes(sessionHash), false)
  })

  it('bootstraps CSRF after reload before account mutation', async () => {
    const bffCalls = []
    const request = guestRequest([])

    const added = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {},
      fetch: async (url, init) => {
        const href = String(url)
        bffCalls.push({ url: href, method: init.method, headers: init.headers })

        if (href.endsWith('/api/v1/cart') && init.method === 'GET') {
          return json(200, emptyAccountCart)
        }

        if (href.endsWith('/api/v1/auth/session/csrf')) {
          return json(200, { csrfSecret: nextCsrf })
        }

        if (href.endsWith('/api/v1/cart/items')) {
          assert.equal(headerValue(init.headers, 'x-csrf-token'), nextCsrf)
          return json(200, accountCart)
        }

        throw new Error(`unexpected url ${href}`)
      },
    })

    assert.equal(cartLoadMode(added), 'account')
    assert.deepEqual(
      bffCalls.map((call) => [call.method, call.url.replace(origin, '')]),
      [
        ['GET', '/api/v1/cart'],
        ['POST', '/api/v1/auth/session/csrf'],
        ['POST', '/api/v1/cart/items'],
      ],
    )
  })

  it('single-flights parallel CSRF bootstraps for concurrent mutations', async () => {
    let csrfCalls = 0
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const request = guestRequest([])

    const fetchImpl = async (url, init) => {
      const href = String(url)

      if (href.endsWith('/api/v1/cart') && init.method === 'GET') {
        return json(200, accountCart)
      }

      if (href.endsWith('/api/v1/auth/session/csrf')) {
        csrfCalls += 1
        await gate
        return json(200, { csrfSecret: nextCsrf })
      }

      return json(200, accountCart)
    }

    const first = addCartItem(request, productId, 1, {
      origin,
      notify: () => {},
      fetch: fetchImpl,
    })
    const second = updateCartItem(request, itemId, 3, {
      origin,
      notify: () => {},
      fetch: fetchImpl,
    })
    release()
    const [added, updated] = await Promise.all([first, second])

    assert.equal(csrfCalls, 1)
    assert.equal(cartLoadMode(added), 'account')
    assert.equal(cartLoadMode(updated), 'account')
  })

  it('does not fall back to guest for invalid_session, 403, 429, or 503', async () => {
    rememberSessionCsrf(csrfSecret)
    const expressCalls = []
    const request = guestRequest(expressCalls)
    const notifies = []

    for (const [status, body] of [
      [401, { code: 'invalid_session' }],
      [403, { code: 'forbidden' }],
      [429, { code: 'rate_limited' }],
      [503, { code: 'unavailable' }],
    ]) {
      const result = await addCartItem(request, productId, 1, {
        origin,
        notify: () => {
          notifies.push(status)
        },
        fetch: async () => json(status, body),
      })

      assert.equal(cartLoadMode(result), 'unavailable')
      assert.equal(isCartUnavailable(result), true)
      assert.equal(result.data, null)
      assert.equal(readCart(result), null)
      assert.ok(result.error)
    }

    assert.equal(expressCalls.length, 0)
    assert.deepEqual(notifies, [])
  })

  it('maps timeout, transport, bad JSON, and unexpected bodies without guest fallback', async () => {
    rememberSessionCsrf(csrfSecret)
    const expressCalls = []
    const request = guestRequest(expressCalls)
    const notifies = []

    const transport = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {
        notifies.push('transport')
      },
      fetch: async () => {
        throw new Error('network down')
      },
    })
    const badJson = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {
        notifies.push('json')
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        async text() {
          return '{not-json'
        },
      }),
    })
    const unexpected = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {
        notifies.push('unexpected')
      },
      fetch: async () => json(200, { code: 'processed' }),
    })
    const timedOut = await addCartItem(request, productId, 1, {
      origin,
      timeoutMs: 20,
      notify: () => {
        notifies.push('timeout')
      },
      fetch: async (_url, init) => {
        await new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'))
            },
            { once: true },
          )
        })
      },
    })

    for (const result of [transport, badJson, unexpected, timedOut]) {
      assert.equal(cartLoadMode(result), 'unavailable')
      assert.equal(result.data, null)
      assert.ok(result.error)
    }

    assert.equal(expressCalls.length, 0)
    assert.deepEqual(notifies, [])
  })

  it('does not mutate or fall back when CSRF bootstrap fails', async () => {
    const expressCalls = []
    const mutationCalls = []
    const request = guestRequest(expressCalls)

    const result = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {},
      fetch: async (url, init) => {
        const href = String(url)

        if (href.endsWith('/api/v1/cart') && init.method === 'GET') {
          return json(200, accountCart)
        }

        if (href.endsWith('/api/v1/auth/session/csrf')) {
          return json(503, { code: 'unavailable' })
        }

        mutationCalls.push(href)
        return json(200, accountCart)
      },
    })

    assert.equal(cartLoadMode(result), 'unavailable')
    assert.equal(mutationCalls.length, 0)
    assert.equal(expressCalls.length, 0)
  })

  it('does not retry a failed account mutation', async () => {
    rememberSessionCsrf(csrfSecret)
    let calls = 0
    const request = guestRequest([])

    const result = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {},
      fetch: async () => {
        calls += 1
        return json(503, { code: 'unavailable' })
      },
    })

    assert.equal(calls, 1)
    assert.equal(cartLoadMode(result), 'unavailable')
  })

  it('keeps an empty account cart distinct from missing session', async () => {
    rememberSessionCsrf(csrfSecret)
    const request = guestRequest([])

    const result = await removeCartItem(request, itemId, {
      origin,
      notify: () => {},
      fetch: async (url, init) => {
        assert.equal(String(url), `${origin}/api/v1/cart/items/${itemId}`)
        assert.equal(init.method, 'DELETE')
        return json(200, emptyAccountCart)
      },
    })

    assert.equal(cartLoadMode(result), 'account')
    assert.equal(isCartUnavailable(result), false)
    assert.deepEqual(readCart(result).items, [])
    assert.equal(result.error, null)
  })

  it('returns validation errors without guest fallback or notify', async () => {
    rememberSessionCsrf(csrfSecret)
    const expressCalls = []
    const notifies = []
    const request = guestRequest(expressCalls)

    const result = await addCartItem(request, productId, 1, {
      origin,
      notify: () => {
        notifies.push('x')
      },
      fetch: async () =>
        json(400, {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request data',
            details: [],
          },
        }),
    })

    assert.equal(cartLoadMode(result), 'account')
    assert.equal(result.status, 400)
    assert.equal(result.error.code, 'VALIDATION_ERROR')
    assert.equal(result.data, null)
    assert.equal(expressCalls.length, 0)
    assert.deepEqual(notifies, [])
  })

  it('passes item id and quantity for account PATCH', async () => {
    rememberSessionCsrf(csrfSecret)
    const request = guestRequest([])
    let body = null

    await updateCartItem(request, itemId, 4, {
      origin,
      notify: () => {},
      fetch: async (url, init) => {
        assert.equal(String(url), `${origin}/api/v1/cart/items/${itemId}`)
        assert.equal(init.method, 'PATCH')
        body = JSON.parse(init.body)
        return json(200, accountCart)
      },
    })

    assert.deepEqual(body, { quantity: 4 })
  })
})

function headerValue(headers, name) {
  if (!headers) {
    return null
  }

  if (typeof headers.get === 'function') {
    return headers.get(name)
  }

  const found = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )
  return found ? found[1] : null
}

function headerHas(headers, name) {
  return headerValue(headers, name) != null
}
