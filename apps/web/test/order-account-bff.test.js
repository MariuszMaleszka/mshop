import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'

const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const accessToken = 'access-token-value'
const refreshToken = 'refresh-token-value'
const browserToken = 'browser-bearer-must-not-be-used'
const userId = randomUUID()
const orderId = randomUUID()
const guestId = randomBytes(32).toString('hex')
const apiBase = 'http://127.0.0.1:3001/api/v1'
const cookieName = accountSessionCookieName(process.env.NODE_ENV)
const calls = []
const originalFetch = globalThis.fetch

globalThis.useRuntimeConfig = () => ({
  bffInternalSecret: secret,
  public: { apiBase },
})

globalThis.defineEventHandler = (handler) => handler
globalThis.setResponseHeader = (event, name, value) => {
  event.node.res.setHeader(name, value)
}
globalThis.setResponseStatus = (event, status) => {
  event.status = status
}
globalThis.getRouterParam = (event, name) => event.params?.[name]

const { default: handler } = await import('../server/api/v1/orders/[id].get.js')

function readySession() {
  return {
    status: 'ready',
    userId,
    accessToken,
    refreshToken,
    keyVersion: 1,
  }
}

function orderBody() {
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
      items: [
        {
          name: 'Item',
          quantity: 1,
          unitGrossAmount: '12900',
          lineGrossAmount: '12900',
          currency: 'PLN',
        },
      ],
    },
    meta: {},
  }
}

function expressError(code, message = 'Safe upstream message') {
  return {
    error: {
      code,
      message,
      details: [],
    },
  }
}

function eventFor(options = {}) {
  const headers = {
    authorization: `Bearer ${browserToken}`,
  }

  if (options.cookie !== null) {
    headers.cookie =
      options.cookie === undefined
        ? `${cookieName}=${sessionId}; shop_guest_session=${guestId}`
        : options.cookie
  }

  return {
    status: undefined,
    params: { id: options.orderId ?? orderId },
    node: {
      req: {
        socket: { remoteAddress: '203.0.113.10' },
        headers,
      },
      res: headerStore(),
    },
  }
}

function headerStore() {
  const headers = new Map()
  return {
    setHeader(name, value) {
      headers.set(String(name).toLowerCase(), value)
    },
    getHeader(name) {
      return headers.get(String(name).toLowerCase())
    },
  }
}

function hidden(body) {
  const visible = JSON.stringify(body)
  assert.equal(visible.includes(accessToken), false)
  assert.equal(visible.includes(refreshToken), false)
  assert.equal(visible.includes(secret), false)
  assert.equal(visible.includes(sessionId), false)
  assert.equal(visible.includes(sha256Hex(sessionId)), false)
  assert.equal(visible.includes(browserToken), false)
}

function installFetch({
  inspectStatus = 200,
  inspectBody = readySession(),
  orderStatus = 200,
  orderBody: upstreamOrder = orderBody(),
  failOrder = false,
} = {}) {
  calls.length = 0
  globalThis.fetch = async (url, options) => {
    calls.push({
      url: String(url),
      method: options.method,
      headers: options.headers,
      body: options.body,
    })

    if (String(url).endsWith('/internal/account-sessions/inspect')) {
      return Response.json(inspectBody, { status: inspectStatus })
    }

    if (failOrder) {
      throw new Error('upstream unavailable')
    }

    return Response.json(upstreamOrder, { status: orderStatus })
  }
}

function orderCalls() {
  return calls.filter((call) => call.url.includes(`/orders/${orderId}`))
}

describe('account order BFF GET', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('loads the account order with a server-side bearer and no-store', async () => {
    installFetch()
    const event = eventFor()
    const body = await handler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 200)
    assert.deepEqual(body, orderBody())
    assert.equal(orderCalls().length, 1)
    assert.deepEqual(orderCalls()[0].headers, {
      authorization: `Bearer ${accessToken}`,
    })
    assert.equal(Object.hasOwn(orderCalls()[0].headers, 'cookie'), false)
    assert.equal(
      Object.hasOwn(orderCalls()[0].headers, 'x-mshop-account-session-hash'),
      false,
    )
    assert.equal(
      orderCalls()[0].headers.authorization.includes(browserToken),
      false,
    )
    hidden(body)
  })

  it('returns no_account_session without calling Express', async () => {
    installFetch()
    const event = eventFor({ cookie: `shop_guest_session=${guestId}` })
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'no_account_session' })
    assert.equal(orderCalls().length, 0)
    hidden(body)
  })

  it('returns invalid_session without guest fallback', async () => {
    installFetch({
      inspectStatus: 401,
      inspectBody: { code: 'invalid_session' },
    })
    const event = eventFor()
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'invalid_session' })
    assert.equal(orderCalls().length, 0)
  })

  it('maps rate_limited and session_pending before Express', async () => {
    installFetch({
      inspectStatus: 429,
      inspectBody: { code: 'rate_limited' },
    })
    const limited = await handler(eventFor())
    installFetch({
      inspectStatus: 503,
      inspectBody: { code: 'session_pending' },
    })
    const pendingEvent = eventFor()
    const pending = await handler(pendingEvent)

    assert.deepEqual(limited, { code: 'rate_limited' })
    assert.equal(pendingEvent.status, 503)
    assert.deepEqual(pending, { code: 'session_pending' })
  })

  it('forwards Express 404 and maps 401/403/429/503 without secrets', async () => {
    installFetch({
      orderStatus: 404,
      orderBody: expressError('NOT_FOUND', 'Resource not found'),
    })
    const missingEvent = eventFor()
    const missing = await handler(missingEvent)
    assert.equal(missingEvent.status, 404)
    assert.equal(missing.error.code, 'NOT_FOUND')

    for (const [status, upstream, code] of [
      [401, 'UNAUTHORIZED', 'unauthorized'],
      [403, 'FORBIDDEN', 'forbidden'],
      [429, 'RATE_LIMITED', 'rate_limited'],
      [503, 'SERVICE_UNAVAILABLE', 'unavailable'],
    ]) {
      installFetch({
        orderStatus: status,
        orderBody: expressError(upstream),
      })
      const event = eventFor()
      const body = await handler(event)
      assert.equal(event.status, status === 503 ? 503 : status)
      assert.deepEqual(body, { code })
      hidden(body)
    }
  })

  it('maps transport failure to unavailable without retry', async () => {
    installFetch({ failOrder: true })
    const event = eventFor()
    const body = await handler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
    assert.equal(orderCalls().length, 1)
    hidden(body)
  })
})
