import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  clearAllCsrfMemory,
  rememberSessionCsrf,
} from '../app/modules/account-login/csrf-memory.js'
import { resetAccountSessionCsrfEnsureForTests } from '../app/modules/account-login/ensure-session-csrf.js'
import {
  checkoutContextsMatch,
  checkoutErrorMessage,
  clearCheckoutAttempt,
  createPinnedCheckoutContext,
  pinCheckoutContextIfAbsent,
  readCheckoutContext,
  submitCheckout,
  validateCheckoutForm,
} from '../app/composables/use-checkout.js'
import {
  displayAmount,
  orderErrorMessage,
} from '../app/composables/use-order.js'
import { resetGuestSession } from '../app/composables/use-guest-session.js'

const sessionCsrfSecret = 'A'.repeat(43)
const validCheckoutBinding = `v1.${'D'.repeat(43)}`
const otherCheckoutBinding = `v1.${'E'.repeat(43)}`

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

function cartWithItem(mode = 'guest', checkoutBinding = validCheckoutBinding) {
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
    mode,
    checkoutBinding: null,
  }

  if (mode === 'account') {
    result.checkoutBinding = checkoutBinding
    result.data.meta = { checkoutBinding }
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
    checkoutBinding: mode === 'account' ? validCheckoutBinding : null,
  }
}

function unavailableCart(code = 'INVALID_SESSION', status = 401) {
  return {
    data: null,
    error: { code, message: 'Authentication required' },
    status,
    mode: 'unavailable',
    checkoutBinding: null,
  }
}

function sessionOk() {
  return {
    data: { data: { authenticated: false }, meta: {} },
    error: null,
    status: 200,
  }
}

function pinnedGuest() {
  return { mode: 'guest', checkoutBinding: null }
}

function pinnedAccount(binding = validCheckoutBinding) {
  return { mode: 'account', checkoutBinding: binding }
}

function createKeyCounter(label) {
  let keys = 0
  return {
    createKey() {
      keys += 1
      return label
    },
    get count() {
      return keys
    },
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

  it('fails closed without a pinned context before any POST', async () => {
    const calls = []
    const keys = createKeyCounter('no-pin-key')
    const storage = memoryStorage()
    const result = await submitCheckout({
      request(path) {
        calls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: keys.createKey,
    })

    assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.equal(result.status, 409)
    assert.deepEqual(calls, [])
    assert.equal(keys.count, 0)
    assert.equal(storage.getItem('shop_checkout_attempt'), null)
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
      loadCart: async () => cartWithItem('guest'),
      storage: memoryStorage(),
      form: individualForm(),
      gate,
      createKey: () => 'key-once',
      getPinnedCheckoutContext: pinnedGuest,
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
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'same-key',
      getPinnedCheckoutContext: pinnedGuest,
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
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      getPinnedCheckoutContext: pinnedGuest,
      createKey() {
        keys += 1
        return 'stored-key'
      },
    })
    const repeated = await submitCheckout({
      request,
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      getPinnedCheckoutContext: pinnedGuest,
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
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'success-key',
      getPinnedCheckoutContext: pinnedGuest,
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
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'converted-key',
      getPinnedCheckoutContext: pinnedGuest,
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
      loadCart: async () => cartWithItem('guest'),
      storage,
      form: individualForm(),
      gate: { current: false },
      createKey: () => 'should-not-run',
      getPinnedCheckoutContext: pinnedGuest,
    })

    assert.equal(converted.code, 'CART_CONVERTED')
    assert.equal(blocked.code, 'CART_CONVERTED')
    assert.deepEqual(blockedCalls, [])
  })
})

describe('checkout context pin lifecycle', () => {
  beforeEach(() => {
    resetGuestSession()
    clearAllCsrfMemory()
    resetAccountSessionCsrfEnsureForTests()
  })

  it('pins only a successful nonempty account or guest load', () => {
    assert.deepEqual(
      createPinnedCheckoutContext(cartWithItem('account')),
      pinnedAccount(),
    )
    assert.deepEqual(
      createPinnedCheckoutContext(cartWithItem('guest')),
      pinnedGuest(),
    )
    assert.equal(createPinnedCheckoutContext(emptyCart('account')), null)
    assert.equal(createPinnedCheckoutContext(emptyCart('guest')), null)
    assert.equal(createPinnedCheckoutContext(unavailableCart()), null)
    assert.equal(
      createPinnedCheckoutContext(cartWithItem('account', null)),
      null,
    )
  })

  it('does not replace an existing pin on later loads', () => {
    const first = createPinnedCheckoutContext(cartWithItem('account'))
    const kept = pinCheckoutContextIfAbsent(
      first,
      cartWithItem('account', otherCheckoutBinding),
    )
    const guestAttempt = pinCheckoutContextIfAbsent(
      first,
      cartWithItem('guest'),
    )

    assert.deepEqual(kept, first)
    assert.deepEqual(guestAttempt, first)
    assert.equal(kept.checkoutBinding, validCheckoutBinding)
  })

  it('keeps pin A when submit sees binding B and blocks both POSTs', async () => {
    rememberSessionCsrf(sessionCsrfSecret)
    let pinned = createPinnedCheckoutContext(cartWithItem('account'))
    const places = []
    const guestCalls = []
    const keys = createKeyCounter('a-to-b-key')
    const storage = memoryStorage()
    const result = await submitCheckout({
      request(path) {
        guestCalls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem('account', otherCheckoutBinding),
      storage,
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: keys.createKey,
      getPinnedCheckoutContext: () => pinned,
      async ensureCsrf() {
        return { ok: true, status: 200, reused: true }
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

    assert.deepEqual(pinned, pinnedAccount())
    assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.equal(result.status, 409)
    assert.deepEqual(places, [])
    assert.deepEqual(guestCalls, [])
    assert.equal(keys.count, 0)
    assert.equal(storage.getItem('shop_checkout_attempt'), null)
  })

  it('treats a new session of the same user like A→B', async () => {
    const places = []
    const guestCalls = []
    const result = await submitCheckout({
      request(path) {
        guestCalls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem('account', otherCheckoutBinding),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'same-user-new-session',
      getPinnedCheckoutContext: () => pinnedAccount(),
      async placeAccountCheckout() {
        places.push(true)
        return { mode: 'unavailable', result: { status: 503 } }
      },
    })

    assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.deepEqual(places, [])
    assert.deepEqual(guestCalls, [])
  })

  it('continues with the current cart when the pinned binding is unchanged', async () => {
    rememberSessionCsrf(sessionCsrfSecret)
    const places = []
    const changedCart = cartWithItem('account')
    changedCart.data.data.items = [
      { id: 'item-1', quantity: 1 },
      { id: 'item-2', quantity: 3 },
    ]
    changedCart.data.data.total_amount = 9999

    const result = await submitCheckout({
      request() {
        throw new Error('guest Express must not run')
      },
      loadCart: async () => changedCart,
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'same-binding-key',
      getPinnedCheckoutContext: () => pinnedAccount(),
      async ensureCsrf() {
        return { ok: true, status: 200, reused: true }
      },
      async placeAccountCheckout(_origin, options) {
        places.push(options)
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
    assert.equal(places.length, 1)
    assert.equal(places[0].checkoutBinding, validCheckoutBinding)
    assert.equal(places[0].idempotencyKey, 'same-binding-key')
  })

  it('blocks account→guest without guest POST', async () => {
    const places = []
    const guestCalls = []
    const keys = createKeyCounter('account-to-guest')
    const result = await submitCheckout({
      request(path) {
        guestCalls.push(path)
        return sessionOk()
      },
      loadCart: async () => cartWithItem('guest'),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: keys.createKey,
      getPinnedCheckoutContext: () => pinnedAccount(),
      async placeAccountCheckout() {
        places.push(true)
        return { mode: 'unavailable', result: { status: 503 } }
      },
    })

    assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.deepEqual(places, [])
    assert.deepEqual(guestCalls, [])
    assert.equal(keys.count, 0)
  })

  it('blocks guest→account without account POST', async () => {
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
      createKey: () => 'guest-to-account',
      getPinnedCheckoutContext: pinnedGuest,
      async placeAccountCheckout() {
        places.push(true)
        return { mode: 'unavailable', result: { status: 503 } }
      },
    })

    assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.deepEqual(places, [])
    assert.deepEqual(guestCalls, [])
  })

  it('allows guest→guest checkout without a binding header', async () => {
    const checkouts = []
    const result = await submitCheckout({
      async request(path, options) {
        if (path === '/session/guest') {
          return sessionOk()
        }
        checkouts.push({
          path,
          key: options.headers['Idempotency-Key'],
          headers: options.headers,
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
      getPinnedCheckoutContext: pinnedGuest,
      async placeAccountCheckout() {
        throw new Error('account checkout must not run')
      },
    })

    assert.equal(result.ok, true)
    assert.equal(checkouts.length, 1)
    assert.equal(checkouts[0].path, '/checkout')
    assert.equal(checkouts[0].key, 'guest-key')
    assert.equal(
      Object.hasOwn(checkouts[0].headers, 'X-Mshop-Checkout-Binding'),
      false,
    )
  })

  it('keeps the pin when a fresh GET errors or returns an empty cart', async () => {
    const pinned = pinnedAccount()
    const places = []
    const guestCalls = []
    const keys = createKeyCounter('fresh-fail')

    for (const loaded of [
      unavailableCart('SERVICE_UNAVAILABLE', 503),
      emptyCart('account'),
    ]) {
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
        createKey: keys.createKey,
        getPinnedCheckoutContext: () => pinned,
        async placeAccountCheckout() {
          places.push(true)
          return { mode: 'unavailable', result: { status: 503 } }
        },
      })

      assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
      assert.deepEqual(pinned, pinnedAccount())
    }

    assert.deepEqual(places, [])
    assert.deepEqual(guestCalls, [])
    assert.equal(keys.count, 0)
  })

  it('matches contexts only when mode and binding agree', () => {
    assert.equal(
      checkoutContextsMatch(
        pinnedAccount(),
        readCheckoutContext(cartWithItem('account')),
      ),
      true,
    )
    assert.equal(
      checkoutContextsMatch(
        pinnedAccount(),
        readCheckoutContext(cartWithItem('account', otherCheckoutBinding)),
      ),
      false,
    )
    assert.equal(
      checkoutContextsMatch(
        pinnedAccount(),
        readCheckoutContext(cartWithItem('guest')),
      ),
      false,
    )
    assert.equal(
      checkoutContextsMatch(
        pinnedGuest(),
        readCheckoutContext(cartWithItem('guest')),
      ),
      true,
    )
  })
})

describe('account-aware checkout routing', () => {
  beforeEach(() => {
    resetGuestSession()
    clearAllCsrfMemory()
    resetAccountSessionCsrfEnsureForTests()
  })

  it('posts account checkout through the BFF with csrf, pinned binding, and idempotency key', async () => {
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
      getPinnedCheckoutContext: () => pinnedAccount(),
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
    assert.equal(places[0].options.checkoutBinding, validCheckoutBinding)
    assert.equal(places[0].options.body.paymentMethod, 'cash')
    assert.deepEqual(guestCalls, [])
  })

  it('maps server CHECKOUT_CONTEXT_CHANGED and keeps a dedicated UI message', async () => {
    rememberSessionCsrf(sessionCsrfSecret)
    const result = await submitCheckout({
      request() {
        return sessionOk()
      },
      loadCart: async () => cartWithItem('account'),
      storage: memoryStorage(),
      form: individualForm(),
      gate: { current: false },
      origin: 'https://shop.example',
      createKey: () => 'context-key',
      getPinnedCheckoutContext: () => pinnedAccount(),
      async ensureCsrf() {
        return { ok: true, status: 200, reused: true }
      },
      async placeAccountCheckout() {
        return {
          mode: 'account',
          result: {
            data: null,
            error: {
              code: 'CHECKOUT_CONTEXT_CHANGED',
              message: 'Checkout session context changed',
            },
            status: 409,
          },
        }
      },
    })

    assert.equal(result.ok, false)
    assert.equal(result.code, 'CHECKOUT_CONTEXT_CHANGED')
    assert.equal(result.status, 409)
    assert.match(
      checkoutErrorMessage(result.code, result.status),
      /CHECKOUT_CONTEXT_CHANGED/,
    )
    assert.equal(
      checkoutErrorMessage(result.code, result.status).includes(
        'SERVICE_UNAVAILABLE',
      ),
      false,
    )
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
      getPinnedCheckoutContext: () => pinnedAccount(),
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
      getPinnedCheckoutContext: () => pinnedAccount(),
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
        meta: { checkoutBinding: validCheckoutBinding },
      },
      error: null,
      status: 200,
      mode: 'account',
      checkoutBinding: validCheckoutBinding,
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
      getPinnedCheckoutContext: () => pinnedAccount(),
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
    assert.equal(places[0].checkoutBinding, validCheckoutBinding)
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
