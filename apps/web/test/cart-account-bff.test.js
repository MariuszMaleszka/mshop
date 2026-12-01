import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, afterEach, describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'
import { loadAccountCart } from '../server/utils/cart-account-bff.js'
import { createCheckoutBinding } from '../server/utils/checkout-binding.js'

const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const sessionHash = sha256Hex(sessionId)
const expectedBinding = createCheckoutBinding({
  sessionHash,
  bffInternalSecret: secret,
})
const accessToken = 'access-token-value'
const refreshToken = 'refresh-token-value'
const userId = randomUUID()
const apiBase = 'http://127.0.0.1:3001/api/v1'
const cookieName = accountSessionCookieName(process.env.NODE_ENV)
const calls = []
const originalFetch = globalThis.fetch
const BINDING_FORMAT = /^v1\.[A-Za-z0-9_-]{43}$/

let runtimeSecretValue = secret

globalThis.useRuntimeConfig = () => ({
  bffInternalSecret: runtimeSecretValue,
  public: { apiBase },
})

globalThis.defineEventHandler = (handler) => handler
globalThis.setResponseHeader = (event, name, value) => {
  event.node.res.setHeader(name, value)
}
globalThis.setResponseStatus = (event, status) => {
  event.status = status
}

const { default: handler } = await import('../server/api/v1/cart/index.get.js')

function readySession() {
  return {
    status: 'ready',
    userId,
    accessToken,
    refreshToken,
    keyVersion: 1,
  }
}

function cartBody(meta = {}) {
  return {
    data: {
      currency: 'PLN',
      items: [],
      total_amount: 0,
    },
    meta: { ...meta },
  }
}

function expectedCartBody(upstreamMeta = {}) {
  return {
    data: {
      currency: 'PLN',
      items: [],
      total_amount: 0,
    },
    meta: { ...upstreamMeta, checkoutBinding: expectedBinding },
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
  const headers = {}

  if (options.cookie !== null) {
    headers.cookie =
      options.cookie === undefined
        ? `${cookieName}=${sessionId}`
        : options.cookie
  }

  return {
    status: undefined,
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
}

function installFetch({
  inspectStatus = 200,
  inspectBody = readySession(),
  cartStatus = 200,
  cartBody: upstreamCart = cartBody(),
  failCart = false,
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

    if (failCart) {
      throw new Error('upstream unavailable')
    }

    return Response.json(upstreamCart, { status: cartStatus })
  }
}

function cartCalls() {
  return calls.filter((call) => call.url.endsWith('/cart'))
}

describe('account cart BFF GET', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  afterEach(() => {
    runtimeSecretValue = secret
  })

  it('loads the account cart with a server-side bearer and no-store', async () => {
    installFetch()
    const event = eventFor()
    const body = await handler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 200)
    assert.deepEqual(body, expectedCartBody())
    assert.match(body.meta.checkoutBinding, BINDING_FORMAT)
    assert.equal(cartCalls().length, 1)
    assert.equal(cartCalls()[0].method, 'GET')
    assert.equal(cartCalls()[0].headers.authorization, `Bearer ${accessToken}`)
    assert.equal(Object.hasOwn(cartCalls()[0].headers, 'x-csrf-token'), false)
    assert.equal(
      Object.hasOwn(cartCalls()[0].headers, 'x-mshop-account-session-hash'),
      false,
    )
    hidden(body)
  })

  it('preserves upstream meta fields and leaves data unchanged', async () => {
    const upstream = cartBody({ source: 'express', note: 'keep' })
    installFetch({ cartBody: upstream })
    const result = await loadAccountCart(eventFor())

    assert.equal(result.status, 200)
    assert.deepEqual(result.body.data, upstream.data)
    assert.deepEqual(result.body.meta, {
      source: 'express',
      note: 'keep',
      checkoutBinding: expectedBinding,
    })
    hidden(result.body)
  })

  it('returns no_account_session when the account cookie is absent', async () => {
    installFetch()
    const event = eventFor({ cookie: null })
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'no_account_session' })
    assert.equal(Object.hasOwn(body, 'meta'), false)
    assert.equal(Object.hasOwn(body, 'checkoutBinding'), false)
    assert.equal(calls.length, 0)
    hidden(body)
  })

  it('returns invalid_session for a rejected cookie without calling Express cart', async () => {
    installFetch()
    const event = eventFor({ cookie: `${cookieName}=` })
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'invalid_session' })
    assert.equal(Object.hasOwn(body, 'checkoutBinding'), false)
    assert.equal(cartCalls().length, 0)
  })

  it('maps inspect invalid_session without guest-eligible code or binding', async () => {
    installFetch({
      inspectStatus: 401,
      inspectBody: { code: 'invalid_session' },
    })
    const result = await loadAccountCart(eventFor())

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'invalid_session' })
    assert.equal(Object.hasOwn(result.body, 'checkoutBinding'), false)
    assert.equal(cartCalls().length, 0)
  })

  it('does not emit a binding when the BFF secret is missing', async () => {
    runtimeSecretValue = ''
    installFetch()
    const result = await loadAccountCart(eventFor())

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(Object.hasOwn(result.body, 'checkoutBinding'), false)
    assert.equal(cartCalls().length, 0)
  })

  it('maps rate_limited and session_pending from inspect', async () => {
    installFetch({
      inspectStatus: 429,
      inspectBody: { code: 'rate_limited' },
    })
    const limited = await loadAccountCart(eventFor())
    installFetch({
      inspectStatus: 503,
      inspectBody: { code: 'session_pending' },
    })
    const pending = await loadAccountCart(eventFor())

    assert.deepEqual(limited, { status: 429, body: { code: 'rate_limited' } })
    assert.deepEqual(pending, {
      status: 503,
      body: { code: 'session_pending' },
    })
  })

  it('maps upstream 401 after a ready session as unauthorized', async () => {
    installFetch({
      cartStatus: 401,
      cartBody: expressError('UNAUTHORIZED'),
    })
    const result = await loadAccountCart(eventFor())

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'unauthorized' })
    assert.equal(cartCalls().length, 1)
    hidden(result.body)
  })

  it('maps transport failure and unexpected payloads to unavailable', async () => {
    installFetch({ failCart: true })
    const transport = await loadAccountCart(eventFor())
    installFetch({ cartStatus: 500, cartBody: { error: {} } })
    const unexpected = await loadAccountCart(eventFor())
    installFetch({
      cartStatus: 200,
      cartBody: { data: { items: 'bad' }, meta: {} },
    })
    const badShape = await loadAccountCart(eventFor())

    assert.deepEqual(transport, { status: 503, body: { code: 'unavailable' } })
    assert.deepEqual(unexpected, { status: 503, body: { code: 'unavailable' } })
    assert.deepEqual(badShape, { status: 503, body: { code: 'unavailable' } })
  })
})
