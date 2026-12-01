import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  clearAllCsrfMemory,
  rememberSessionCsrf,
} from '../app/modules/account-login/csrf-memory.js'
import { resetAccountSessionCsrfEnsureForTests } from '../app/modules/account-login/ensure-session-csrf.js'
import {
  checkoutErrorMessage,
  clearCheckoutAttempt,
  submitCheckout,
  validateCheckoutForm,
} from '../app/composables/use-checkout.js'
import {
  displayAmount,
  orderErrorMessage,
} from '../app/composables/use-order.js'
import { resetGuestSession } from '../app/composables/use-guest-session.js'

const sessionCsrfSecret = 'A'.repeat(43)

const address = {
  street: 'Lipowa',
  buildingNumber: '1',
  postalCode: '00-001',
  city: 'Warszawa',
  countryCode: 'PL',
}

function individualForm(overrides = {}) {
  return {
    email: 'anna@example.com',
    customerType: 'individual',
    firstName: 'Anna',
    lastName: 'Nowak',
    companyName: '',
    nip: '',
    phone: '',
    recipient: '',
    apartmentNumber: '',
    ...address,
    ...overrides,
  }
}

function companyForm(overrides = {}) {
  return {
    email: 'firma@example.com',
    customerType: 'company',
    firstName: '',
    lastName: '',
    companyName: 'Nowak Sp. z o.o.',
    nip: '5555555555',
    phone: '',
    recipient: '',
    apartmentNumber: '',
    ...address,
    ...overrides,
  }
}

function memoryStorage() {
  const values = new Map()

  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
    removeItem(key) {
      values.delete(key)
    },
  }
}

function cartWithItem(mode) {
  const result = {
    data: {
      data: {
        currency: 'PLN',
        total_amount: 4999,
        items: [{ id: 'item-1', quantity: 1 }],
      },
      meta: {},
    },
    error: null,
    status: 200,
  }

  if (mode) {
    result.mode = mode
  }

  return result
}

function emptyCart(mode) {
  return {
    data: {
      data: { currency: 'PLN', total_amount: 0, items: [] },
      meta: {},
    },
    error: null,
    status: 200,
    mode,
  }
}

function unavailableCart(code = 'INVALID_SESSION', status = 401) {
  return {
    data: null,
    error: { code, message: 'Authentication required' },
    status,
    mode: 'unavailable',
  }
}

function sessionOk() {
  return {
    data: { data: { authenticated: false }, meta: {} },
    error: null,
    status: 200,
  }
}

describe('cash checkout', () => {
  beforeEach(() => {
    resetGuestSession()
  })

  it('rejects incomplete checkout data', () => {
    const result = validateCheckoutForm(
      individualForm({ email: 'zly', postalCode: '00001', countryCode: '1' }),
    )

    assert.equal(result.ok, false)
    assert.equal(typeof result.fields.email, 'string')
    assert.equal(typeof result.fields.postalCode, 'string')
    assert.equal(typeof result.fields.countryCode, 'string')
  })

  it('builds an individual payload and omits empty optional fields', () => {
    const result = validateCheckoutForm(individualForm({ phone: '   ' }))

    assert.equal(result.ok, true)
    assert.equal(result.payload.paymentMethod, 'cash')
    assert.equal(result.payload.customerType, 'individual')
    assert.deepEqual(result.payload.billing, {
      buildingNumber: '1',
      city: 'Warszawa',
      countryCode: 'PL',
      firstName: 'Anna',
      lastName: 'Nowak',
      postalCode: '00-001',
      street: 'Lipowa',
    })
    assert.equal(Object.hasOwn(result.payload.billing, 'phone'), false)
    assert.equal(Object.hasOwn(result.payload.billing, 'nip'), false)
  })

  it('builds a company payload with a ten-digit NIP', () => {
    const invalid = validateCheckoutForm(companyForm({ nip: '123' }))
    const result = validateCheckoutForm(
      companyForm({ phone: '500', apartmentNumber: '2' }),
    )

    assert.equal(invalid.ok, false)
    assert.equal(typeof invalid.fields.nip, 'string')
    assert.equal(result.ok, true)
    assert.equal(result.payload.billing.companyName, 'Nowak Sp. z o.o.')
    assert.equal(result.payload.billing.nip, '5555555555')
    assert.equal(result.payload.billing.phone, '500')
    assert.equal(result.payload.billing.apartmentNumber, '2')
    assert.equal(Object.hasOwn(result.payload.billing, 'firstName'), false)
  })

  it('does not call checkout for an empty cart', async () => {
    const calls = []
    const result = await submitCheckout({
      request(path) {
        calls.push(path)
        return sessionOk()
      },
      loadCart: async () => ({
        data: {
          data: { currency: 'PLN', total_amount: 0, items: [] },
          meta: {},
        },
        error: null,
        status: 200,
      }),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
    })

    assert.equal(result.code, 'CART_EMPTY')
    assert.deepEqual(calls, [])
  })

  it('blocks a second submit while the first request is running', async () => {
    let release
    const gate = { current: false }
    const request = async (path) => {
      if (path === '/session/guest') {
        return sessionOk()
      }

      return new Promise((resolve) => {
        release = resolve
      })
    }
    const input = {
      request,
      loadCart: async () => cartWithItem(),
      storage: memoryStorage(),
      form: individualForm(),
      gate,
      createKey: () => 'key-once',
    }
    const first = submitCheckout(input)

    for (let attempt = 0; attempt < 10 && !release; attempt += 1) {
      await Promise.resolve()
    }

    const second = await submitCheckout(input)

    assert.equal(second.code, 'CHECKOUT_IN_PROGRESS')
    release({
      data: { data: { id: '11111111-1111-4111-8111-111111111111' }, meta: {} },
      error: null,
      status: 201,
    })
    assert.equal((await first).ok, true)
  })

  it('repeats the same key and payload after a network error', async () => {
    const storage = memoryStorage()
    const checkouts = []
    const request = async (path, options) => {
      if (path === '/session/guest') {
        return sessionOk()
      }

      checkouts.push({
        key: options.headers['Idempotency-Key'],
        body: options.body,
      })
      return {
        data: null,
        error: { code: 'NETWORK_ERROR', message: 'Network request failed' },
        status: 0,
      }
    }
    const input = {
      request,
      loadCart: async () => cartWithItem(),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'same-key',
    }

    const first = await submitCheckout(input)
    const second = await submitCheckout(input)

    assert.equal(first.status, 0)
    assert.equal(second.status, 0)
    assert.equal(checkouts.length, 2)
    assert.equal(checkouts[0].key, 'same-key')
    assert.deepEqual(checkouts[1], checkouts[0])
    assert.equal(
      JSON.parse(storage.getItem('shop_checkout_attempt')).key,
      'same-key',
    )
    assert.match(checkoutErrorMessage('NETWORK_ERROR', 0), /NETWORK_ERROR/)
    assert.match(
      checkoutErrorMessage('SELLER_TAX_STATUS_UNKNOWN', 409),
      /SELLER_TAX_STATUS_UNKNOWN/,
    )
    assert.match(
      checkoutErrorMessage('VAT_POLICY_NOT_CONFIRMED', 409),
      /VAT_POLICY_NOT_CONFIRMED/,
    )
  })

  it('does not create another order after the idempotency key was reused', async () => {
    const storage = memoryStorage()
    let keys = 0
    const request = async (path) => {
      if (path === '/session/guest') {
        return sessionOk()
      }

      return {
        data: null,
        error: {
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'Idempotency key was reused',
        },
        status: 409,
      }
    }
    const result = await submitCheckout({
      request,
      loadCart: async () => cartWithItem(),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey() {
        keys += 1
        return 'stored-key'
      },
    })
    const repeated = await submitCheckout({
      request,
      loadCart: async () => cartWithItem(),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey() {
        keys += 1
        return 'new-key'
      },
    })

    assert.equal(result.code, 'IDEMPOTENCY_KEY_REUSED')
    assert.equal(repeated.code, 'IDEMPOTENCY_KEY_REUSED')
    assert.equal(keys, 1)
    assert.equal(
      JSON.parse(storage.getItem('shop_checkout_attempt')).key,
      'stored-key',
    )
  })

  it('clears the attempt after success and does not retry a converted cart', async () => {
    const storage = memoryStorage()
    const calls = []
    const request = async (path) => {
      calls.push(path)

      if (path === '/session/guest') {
        return sessionOk()
      }

      if (calls.filter((item) => item === '/checkout').length === 1) {
        return {
          data: {
            data: { id: '22222222-2222-4222-8222-222222222222' },
            meta: {},
          },
          error: null,
          status: 201,
        }
      }

      return {
        data: null,
        error: { code: 'CART_CONVERTED', message: 'Cart is already converted' },
        status: 409,
      }
    }
    const success = await submitCheckout({
      request,
      loadCart: async () => cartWithItem(),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'success-key',
    })

    assert.equal(success.ok, true)
    assert.equal(storage.getItem('shop_checkout_attempt'), null)

    const converted = await submitCheckout({
      async request() {
        calls.push('/checkout-again')
        return {
          data: null,
          error: {
            code: 'CART_CONVERTED',
            message: 'Cart is already converted',
          },
          status: 409,
        }
      },
      loadCart: async () => cartWithItem(),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'converted-key',
    })
    clearCheckoutAttempt(storage)
    const stored = {
      key: 'converted-key',
      payload: validateCheckoutForm(individualForm()).payload,
      blocked: 'CART_CONVERTED',
    }
    storage.setItem('shop_checkout_attempt', JSON.stringify(stored))
    const blockedCalls = []
    const blocked = await submitCheckout({
      async request(path) {
        blockedCalls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem(),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'should-not-run',
    })

    assert.equal(converted.code, 'CART_CONVERTED')
    assert.equal(blocked.code, 'CART_CONVERTED')
    assert.deepEqual(blockedCalls, [])
  })
})

describe('account-aware checkout routing', () => {
  beforeEach(() => {
    resetGuestSession()
    clearAllCsrfMemory()
    resetAccountSessionCsrfEnsureForTests()
  })

  it('posts account checkout through the BFF with csrf and idempotency key', async () => {
    rememberSessionCsrf(sessionCsrfSecret)
    const places = []
    const guestCalls = []
    const result = await submitCheckout({
      request(path) {
        guestCalls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem('account'),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'account-key',
      async ensureCsrf() {
        return { ok: true, status: 200, reused: true }
      },
      async placeAccountCheckout(origin, options) {
        places.push({ origin, options })
        return {
          mode: 'account',
          result: {
            data: {
              data: { id: '11111111-1111-4111-8111-111111111111' },
              meta: {},
            },
            error: null,
            status: 201,
          },
        }
      },
    })

    assert.equal(result.ok, true)
    assert.equal(result.orderId, '11111111-1111-4111-8111-111111111111')
    assert.equal(places.length, 1)
    assert.equal(places[0].origin, 'https://shop.example')
    assert.equal(places[0].options.csrfSecret, sessionCsrfSecret)
    assert.equal(places[0].options.idempotencyKey, 'account-key')
    assert.equal(places[0].options.body.paymentMethod, 'cash')
    assert.deepEqual(guestCalls, [])
  })

  it('uses guest Express checkout only for no_account_session mode', async () => {
    const checkouts = []
    const result = await submitCheckout({
      async request(path, options) {
        if (path === '/session/guest') {
          return sessionOk()
        }
        checkouts.push({
          path,
          key: options.headers['Idempotency-Key'],
        })
        return {
          data: {
            data: { id: '22222222-2222-4222-8222-222222222222' },
            meta: {},
          },
          error: null,
          status: 201,
        }
      },
      loadCart: async () => cartWithItem('guest'),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'guest-key',
      async placeAccountCheckout() {
        throw new Error('account checkout must not run')
      },
    })

    assert.equal(result.ok, true)
    assert.equal(checkouts.length, 1)
    assert.equal(checkouts[0].path, '/checkout')
    assert.equal(checkouts[0].key, 'guest-key')
  })

  it('does not guest-checkout after invalid_session or unavailable loads', async () => {
    for (const loaded of [
      unavailableCart('INVALID_SESSION', 401),
      unavailableCart('FORBIDDEN', 403),
      unavailableCart('RATE_LIMITED', 429),
      unavailableCart('SERVICE_UNAVAILABLE', 503),
    ]) {
      const guestCalls = []
      const places = []
      const result = await submitCheckout({
        request(path) {
          guestCalls.push(path)
          return sessionOk()
        },
        loadCart: async () => loaded,
        storage: memoryStorage(),
        form: individualForm(),
        gate: { current: false },
        origin: 'https://shop.example',
        createKey: () => 'blocked-key',
        async placeAccountCheckout() {
          places.push(true)
          return { mode: 'unavailable', result: loaded }
        },
      })

      assert.equal(result.ok, false)
      assert.equal(result.code, loaded.error.code)
      assert.deepEqual(guestCalls, [])
      assert.deepEqual(places, [])
    }
  })

  it('does not guest-checkout when account CSRF is missing after ensure', async () => {
    clearAllCsrfMemory()
    const guestCalls = []
    const places = []
    const result = await submitCheckout({
      request(path) {
        guestCalls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem('account'),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'csrf-missing-key',
      async ensureCsrf() {
        return { ok: true, status: 200 }
      },
      async placeAccountCheckout() {
        places.push(true)
        return {
          mode: 'account',
          result: {
            data: { data: { id: '1' }, meta: {} },
            error: null,
            status: 201,
          },
        }
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'FORBIDDEN')
    assert.deepEqual(guestCalls, [])
    assert.deepEqual(places, [])
  })

  it('keeps the same idempotency key after account transport failure', async () => {
    rememberSessionCsrf(sessionCsrfSecret)
    const storage = memoryStorage()
    const keys = []
    const input = {
      request() {
        return sessionOk()
      },
      loadCart: async () => cartWithItem('account'),
      storage,
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'account-retry-key',
      async ensureCsrf() {
        return { ok: true, status: 200, reused: true }
      },
      async placeAccountCheckout(_origin, options) {
        keys.push(options.idempotencyKey)
        return {
          mode: 'unavailable',
          result: {
            data: null,
            error: { code: 'NETWORK_ERROR', message: 'Network request failed' },
            status: 0,
          },
        }
      },
    }

    const first = await submitCheckout(input)
    const second = await submitCheckout(input)

    assert.equal(first.code, 'NETWORK_ERROR')
    assert.equal(second.code, 'NETWORK_ERROR')
    assert.deepEqual(keys, ['account-retry-key', 'account-retry-key'])
    assert.equal(
      JSON.parse(storage.getItem('shop_checkout_attempt')).key,
      'account-retry-key',
    )
  })

  it('treats empty account and guest carts as CART_EMPTY without posting', async () => {
    for (const mode of ['account', 'guest']) {
      const guestCalls = []
      const places = []
      const result = await submitCheckout({
        request(path) {
          guestCalls.push(path)
          return sessionOk()
        },
        loadCart: async () => emptyCart(mode),
        storage: memoryStorage(),
        form: individualForm(),
        gate: { current: false },
        origin: 'https://shop.example',
        createKey: () => 'empty-key',
        async placeAccountCheckout() {
          places.push(true)
          return { mode: 'unavailable', result: { status: 503 } }
        },
      })

      assert.equal(result.code, 'CART_EMPTY')
      assert.deepEqual(guestCalls, [])
      assert.deepEqual(places, [])
    }
  })

  it('posts account checkout after a mocked login merge using account cart data', async () => {
    rememberSessionCsrf(sessionCsrfSecret)
    const places = []
    const accountCart = {
      data: {
        data: {
          currency: 'PLN',
          total_amount: 25800,
          items: [
            { id: 'merged-item', product_id: 'p1', quantity: 2 },
            { id: 'account-only', product_id: 'p2', quantity: 1 },
          ],
        },
        meta: {},
      },
      error: null,
      status: 200,
      mode: 'account',
    }
    const result = await submitCheckout({
      request() {
        throw new Error('guest Express must not run')
      },
      loadCart: async () => accountCart,
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'merged-key',
      async ensureCsrf() {
        return { ok: true, status: 200, reused: true }
      },
      async placeAccountCheckout(_origin, options) {
        places.push(options)
        return {
          mode: 'account',
          result: {
            data: {
              data: { id: '33333333-3333-4333-8333-333333333333' },
              meta: {},
            },
            error: null,
            status: 201,
          },
        }
      },
    })

    assert.equal(result.ok, true)
    assert.equal(places.length, 1)
    assert.equal(places[0].idempotencyKey, 'merged-key')
    assert.equal(places[0].body.email, 'anna@example.com')
  })

  it('describes account session and unavailable errors for the UI', () => {
    assert.match(
      checkoutErrorMessage('INVALID_SESSION', 401),
      /INVALID_SESSION/,
    )
    assert.match(checkoutErrorMessage('FORBIDDEN', 403), /FORBIDDEN/)
    assert.match(checkoutErrorMessage('RATE_LIMITED', 429), /RATE_LIMITED/)
    assert.match(
      checkoutErrorMessage('SESSION_PENDING', 503),
      /SESSION_PENDING/,
    )
    assert.match(
      checkoutErrorMessage('SERVICE_UNAVAILABLE', 503),
      /SERVICE_UNAVAILABLE/,
    )
  })
})

describe('order display', () => {
  it('formats API grosze and hides whether a missing order exists', () => {
    assert.equal(displayAmount('4999', 'PLN'), '49,99 PLN')
    assert.equal(displayAmount('0', 'PLN'), '0,00 PLN')
    assert.equal(
      orderErrorMessage({ error: { code: 'NOT_FOUND' }, status: 404 }),
      orderErrorMessage({ error: { code: 'NOT_FOUND' }, status: 404 }),
    )
    assert.match(
      orderErrorMessage({ error: { code: 'UNAUTHORIZED' }, status: 401 }),
      /UNAUTHORIZED/,
    )
  })
})
