import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'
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
const cookieName = accountSessionCookieName(process.env.NODE_ENV)
const sessionHash = sha256Hex(sessionId)
const checkoutBinding = createCheckoutBinding({
  sessionHash,
  bffInternalSecret: secret,
})
const idempotencyKey = 'checkout-route-key-1'
const orderId = '99999999-9999-4999-8999-999999999999'
const state = {
  inspectStatus: 200,
  inspectBody: null,
  checkoutStatus: 201,
  checkoutBody: null,
  failCheckout: false,
}
const fetchCalls = []
const originalFetch = globalThis.fetch

state.inspectBody = {
  status: 'ready',
  userId,
  accessToken,
  refreshToken,
  keyVersion: 1,
}
state.checkoutBody = {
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

globalThis.defineEventHandler = (handler) => handler
globalThis.setResponseHeader = (event, name, value) => {
  event.node.res.setHeader(name, value)
}
globalThis.getRequestHeader = (event, name) =>
  event.node.req.headers[String(name).toLowerCase()]
globalThis.setResponseStatus = (event, status) => {
  event.status = status
}
globalThis.readBody = async (event) => event.body
globalThis.useRuntimeConfig = () => ({
  bffInternalSecret: secret,
  bffAllowedOrigin: allowed,
  public: { apiBase },
})
globalThis.fetch = async (url, options) => {
  fetchCalls.push({
    url: String(url),
    method: options.method,
    headers: options.headers,
    body: options.body,
  })

  if (String(url).endsWith('/internal/account-sessions/inspect')) {
    return Response.json(state.inspectBody, { status: state.inspectStatus })
  }

  if (state.failCheckout) {
    throw new Error('upstream unavailable')
  }

  return Response.json(state.checkoutBody, { status: state.checkoutStatus })
}

const { default: checkoutHandler } =
  await import('../server/api/v1/checkout.post.js')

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

function createEvent(headers = {}, extras = {}) {
  return {
    status: undefined,
    body: extras.body ?? checkoutBody(),
    node: {
      req: {
        socket: { remoteAddress: '203.0.113.10' },
        headers: {
          origin: allowed,
          cookie: `${cookieName}=${sessionId}; shop_guest_session=${guestId}`,
          'x-csrf-token': csrfSecret,
          'x-mshop-checkout-binding': checkoutBinding,
          'idempotency-key': idempotencyKey,
          authorization: `Bearer ${browserToken}`,
          ...headers,
        },
      },
      res: {
        headers: new Map(),
        setHeader(name, value) {
          this.headers.set(String(name).toLowerCase(), value)
        },
        getHeader(name) {
          return this.headers.get(String(name).toLowerCase())
        },
      },
    },
  }
}

function checkoutCalls() {
  return fetchCalls.filter((call) => call.url.endsWith('/checkout'))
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

describe('account checkout route', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('sets no-store and posts with server-derived credentials', async () => {
    state.inspectStatus = 200
    state.checkoutStatus = 201
    state.failCheckout = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await checkoutHandler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 201)
    assert.deepEqual(body, state.checkoutBody)
    assert.equal(checkoutCalls().length, 1)
    assert.deepEqual(checkoutCalls()[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    })
    assert.equal(Object.hasOwn(checkoutCalls()[0].headers, 'cookie'), false)
    assert.deepEqual(JSON.parse(checkoutCalls()[0].body), checkoutBody())
    assertHidden(body)
  })

  it('returns no_account_session when the account cookie is absent', async () => {
    fetchCalls.length = 0
    const event = createEvent({ cookie: `shop_guest_session=${guestId}` })
    const body = await checkoutHandler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'no_account_session' })
    assert.equal(checkoutCalls().length, 0)
    assertHidden(body)
  })

  it('keeps invalid_session distinct from no_account_session', async () => {
    fetchCalls.length = 0
    state.inspectStatus = 401
    state.inspectBody = { code: 'invalid_session' }
    const event = createEvent()
    const body = await checkoutHandler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'invalid_session' })
    assert.equal(checkoutCalls().length, 0)
    state.inspectStatus = 200
    state.inspectBody = {
      status: 'ready',
      userId,
      accessToken,
      refreshToken,
      keyVersion: 1,
    }
  })

  it('rejects missing csrf and bad origin with no-store', async () => {
    fetchCalls.length = 0
    const missingCsrf = createEvent({ 'x-csrf-token': undefined })
    delete missingCsrf.node.req.headers['x-csrf-token']
    const csrfBody = await checkoutHandler(missingCsrf)
    const badOrigin = createEvent({ origin: 'https://evil.example' })
    const originBody = await checkoutHandler(badOrigin)

    assert.equal(missingCsrf.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(missingCsrf.status, 403)
    assert.deepEqual(csrfBody, { code: 'forbidden' })
    assert.equal(badOrigin.status, 403)
    assert.deepEqual(originBody, { code: 'forbidden' })
    assert.equal(checkoutCalls().length, 0)
  })

  it('does not invent an Idempotency-Key when absent', async () => {
    fetchCalls.length = 0
    state.checkoutStatus = 400
    state.checkoutBody = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request data',
        details: [
          {
            location: 'header',
            path: 'Idempotency-Key',
            code: 'invalid',
            message:
              'Idempotency-Key must be 1 to 255 visible ASCII characters',
          },
        ],
      },
    }
    const event = createEvent({ 'idempotency-key': undefined })
    delete event.node.req.headers['idempotency-key']
    const body = await checkoutHandler(event)

    assert.equal(checkoutCalls().length, 1)
    assert.equal(
      Object.hasOwn(checkoutCalls()[0].headers, 'idempotency-key'),
      false,
    )
    assert.equal(event.status, 400)
    assert.equal(body.error.code, 'VALIDATION_ERROR')
    state.checkoutStatus = 201
    state.checkoutBody = {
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
  })

  it('maps transport failure to unavailable without retry', async () => {
    fetchCalls.length = 0
    state.failCheckout = true
    const event = createEvent()
    const body = await checkoutHandler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
    assert.equal(checkoutCalls().length, 1)
    assertHidden(body)
    state.failCheckout = false
  })
})
