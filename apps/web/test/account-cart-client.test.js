import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  cartLoadMode,
  isCartUnavailable,
  loadCart,
  readCart,
} from '../app/composables/use-cart.js'
import { loadAccountCartFromBff } from '../app/modules/cart/account-cart-client.js'
import { resetGuestSession } from '../app/composables/use-guest-session.js'

const origin = 'http://localhost:3000'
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
      items: [{ id: 'g1', quantity: 1 }],
      total_amount: 1,
    },
    meta: {},
  },
  error: null,
  status: 200,
}

const validBinding = `v1.${'A'.repeat(43)}`
const otherBinding = `v1.${'B'.repeat(43)}`

const accountCart = {
  data: {
    currency: 'PLN',
    items: [{ id: 'a1', quantity: 2 }],
    total_amount: 2,
  },
  meta: { checkoutBinding: validBinding },
}

const emptyAccountCart = {
  data: {
    currency: 'PLN',
    items: [],
    total_amount: 0,
  },
  meta: { checkoutBinding: validBinding },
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

describe('account cart client and useCart load router', () => {
  it('loads account cart from the Nuxt BFF without a bearer', async () => {
    const calls = []
    const loaded = await loadAccountCartFromBff(origin, {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return json(200, accountCart)
      },
    })

    assert.equal(loaded.mode, 'account')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${origin}/api/v1/cart`)
    assert.equal(calls[0].init.method, 'GET')
    assert.equal(calls[0].init.credentials, 'include')
    assert.equal(headerValue(calls[0].init, 'authorization'), null)
    assert.equal(
      headerValue(calls[0].init, 'x-mshop-account-session-hash'),
      null,
    )
    assert.deepEqual(readCart(loaded.result).items, accountCart.data.items)
    assert.equal(loaded.checkoutBinding, validBinding)
    assert.equal(JSON.stringify(loaded).includes(accessToken), false)
    assert.equal(JSON.stringify(loaded).includes(sessionHash), false)
  })

  it('reads only a strictly formatted checkoutBinding from meta', async () => {
    const missing = await loadAccountCartFromBff(origin, {
      fetch: async () =>
        json(200, {
          data: accountCart.data,
          meta: {},
        }),
    })
    const malformed = await loadAccountCartFromBff(origin, {
      fetch: async () =>
        json(200, {
          data: accountCart.data,
          meta: { checkoutBinding: 'v1.not-valid' },
        }),
    })
    const valid = await loadAccountCartFromBff(origin, {
      fetch: async () => json(200, accountCart),
    })

    assert.equal(missing.mode, 'account')
    assert.equal(missing.checkoutBinding, null)
    assert.equal(malformed.mode, 'account')
    assert.equal(malformed.checkoutBinding, null)
    assert.equal(valid.checkoutBinding, validBinding)
  })

  it('replaces checkoutBinding on each account load and clears on guest or error', async () => {
    resetGuestSession()
    const request = async (path) => {
      if (path === '/session/guest') {
        return sessionOk
      }
      return guestCart
    }

    const first = await loadCart(request, {
      origin,
      fetch: async () => json(200, accountCart),
    })
    const replaced = await loadCart(request, {
      origin,
      fetch: async () =>
        json(200, {
          data: accountCart.data,
          meta: { checkoutBinding: otherBinding },
        }),
    })
    const guest = await loadCart(request, {
      origin,
      fetch: async () => json(401, { code: 'no_account_session' }),
    })
    const failed = await loadCart(request, {
      origin,
      fetch: async () => json(503, { code: 'unavailable' }),
    })

    assert.equal(first.checkoutBinding, validBinding)
    assert.equal(replaced.checkoutBinding, otherBinding)
    assert.equal(guest.mode, 'guest')
    assert.equal(guest.checkoutBinding, null)
    assert.equal(failed.mode, 'unavailable')
    assert.equal(failed.checkoutBinding, null)
  })

  it('treats an empty account cart as account mode, not unavailable', async () => {
    const loaded = await loadCart(async () => guestCart, {
      origin,
      fetch: async () => json(200, emptyAccountCart),
    })

    assert.equal(cartLoadMode(loaded), 'account')
    assert.equal(isCartUnavailable(loaded), false)
    assert.equal(loaded.error, null)
    assert.deepEqual(readCart(loaded).items, [])
  })

  it('treats no_account_session as guest-eligible', async () => {
    const loaded = await loadAccountCartFromBff(origin, {
      fetch: async () => json(401, { code: 'no_account_session' }),
    })

    assert.deepEqual(loaded, { mode: 'guest' })
  })

  it('does not treat invalid_session, unauthorized, 403, 429, or 503 as guest', async () => {
    for (const [status, body] of [
      [401, { code: 'invalid_session' }],
      [401, { code: 'unauthorized' }],
      [403, { code: 'forbidden' }],
      [429, { code: 'rate_limited' }],
      [503, { code: 'session_pending' }],
      [503, { code: 'unavailable' }],
    ]) {
      const loaded = await loadAccountCartFromBff(origin, {
        fetch: async () => json(status, body),
      })

      assert.equal(loaded.mode, 'unavailable')
      assert.equal(loaded.result.data, null)
      assert.ok(loaded.result.error)
      assert.equal(loaded.result.status, status)
    }
  })

  it('maps timeout, transport, and invalid JSON to unavailable without guest fetch', async () => {
    resetGuestSession()
    const expressCalls = []
    const request = async (path) => {
      expressCalls.push(path)
      return guestCart
    }

    const transport = await loadCart(request, {
      origin,
      fetch: async () => {
        throw new Error('network down')
      },
    })
    const invalidJson = await loadCart(request, {
      origin,
      fetch: async () => ({
        ok: true,
        status: 200,
        async text() {
          return '{not-json'
        },
      }),
    })
    const unexpected = await loadCart(request, {
      origin,
      fetch: async () => json(200, { code: 'processed' }),
    })
    const timedOut = await loadCart(request, {
      origin,
      timeoutMs: 20,
      fetch: async (_url, init) => {
        if (init.signal?.aborted) {
          throw new Error('aborted')
        }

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

    for (const loaded of [transport, invalidJson, unexpected, timedOut]) {
      assert.equal(cartLoadMode(loaded), 'unavailable')
      assert.equal(isCartUnavailable(loaded), true)
      assert.equal(loaded.data, null)
      assert.equal(readCart(loaded), null)
      assert.ok(loaded.error)
    }

    assert.equal(expressCalls.length, 0)
  })

  it('keeps guest loadCart behavior when origin is omitted', async () => {
    resetGuestSession()
    const calls = []
    const request = async (path) => {
      calls.push(path)
      return path === '/session/guest' ? sessionOk : guestCart
    }

    const loaded = await loadCart(request)

    assert.equal(cartLoadMode(loaded), 'guest')
    assert.equal(loaded.error, null)
    assert.deepEqual(readCart(loaded).items[0].id, 'g1')
    assert.deepEqual(calls, ['/session/guest', '/cart'])
  })

  it('uses account BFF when origin is set and session is ready', async () => {
    resetGuestSession()
    const expressCalls = []
    const request = async (path) => {
      expressCalls.push(path)
      return guestCart
    }

    const loaded = await loadCart(request, {
      origin,
      fetch: async () => json(200, accountCart),
    })

    assert.equal(expressCalls.length, 0)
    assert.equal(cartLoadMode(loaded), 'account')
    assert.deepEqual(readCart(loaded).items[0].id, 'a1')
  })

  it('falls back to guest only for no_account_session', async () => {
    resetGuestSession()
    const expressCalls = []
    const request = async (path) => {
      expressCalls.push(path)
      return path === '/session/guest' ? sessionOk : guestCart
    }

    const loaded = await loadCart(request, {
      origin,
      fetch: async () => json(401, { code: 'no_account_session' }),
    })

    assert.deepEqual(expressCalls, ['/session/guest', '/cart'])
    assert.equal(cartLoadMode(loaded), 'guest')
    assert.deepEqual(readCart(loaded).items[0].id, 'g1')
  })

  it('does not fall back to guest on invalid_session, 403, 429, or 503', async () => {
    resetGuestSession()
    const expressCalls = []
    const request = async (path) => {
      expressCalls.push(path)
      return guestCart
    }

    for (const [status, body] of [
      [401, { code: 'invalid_session' }],
      [403, { code: 'forbidden' }],
      [429, { code: 'rate_limited' }],
      [503, { code: 'unavailable' }],
    ]) {
      const loaded = await loadCart(request, {
        origin,
        fetch: async () => json(status, body),
      })

      assert.equal(cartLoadMode(loaded), 'unavailable')
      assert.equal(isCartUnavailable(loaded), true)
      assert.equal(readCart(loaded), null)
    }

    assert.equal(expressCalls.length, 0)
  })

  it('does not invent an empty cart on account failure', async () => {
    const loaded = await loadCart(async () => guestCart, {
      origin,
      fetch: async () => json(503, { code: 'session_pending' }),
    })

    assert.equal(loaded.data, null)
    assert.equal(readCart(loaded), null)
    assert.equal(isCartUnavailable(loaded), true)
    assert.equal(loaded.error.code, 'SESSION_PENDING')
  })

  it('distinguishes unavailable from a successful empty account cart', async () => {
    const empty = await loadCart(async () => guestCart, {
      origin,
      fetch: async () => json(200, emptyAccountCart),
    })
    const failed = await loadCart(async () => guestCart, {
      origin,
      fetch: async () => json(503, { code: 'unavailable' }),
    })

    assert.equal(cartLoadMode(empty), 'account')
    assert.deepEqual(readCart(empty).items, [])
    assert.equal(isCartUnavailable(empty), false)

    assert.equal(cartLoadMode(failed), 'unavailable')
    assert.equal(readCart(failed), null)
    assert.equal(isCartUnavailable(failed), true)
  })
})

function headerValue(init, name) {
  const headers = init?.headers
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
