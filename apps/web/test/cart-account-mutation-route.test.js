import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'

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
const cookieName = accountSessionCookieName(process.env.NODE_ENV)
const sessionHash = sha256Hex(sessionId)
const state = {
  inspectStatus: 200,
  inspectBody: null,
  mutationStatus: 200,
  mutationBody: null,
  failMutation: false,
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
state.mutationBody = {
  data: {
    currency: 'PLN',
    items: [
      {
        id: itemId,
        product_id: productId,
        name: 'Item',
        price_amount: 12900,
        currency: 'PLN',
        quantity: 1,
      },
    ],
    total_amount: 12900,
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
globalThis.getRouterParam = (event, name) => event.params?.[name]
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

  if (state.failMutation) {
    throw new Error('upstream unavailable')
  }

  return Response.json(state.mutationBody, { status: state.mutationStatus })
}

const { default: postHandler } =
  await import('../server/api/v1/cart/items.post.js')
const { default: patchHandler } =
  await import('../server/api/v1/cart/items/[id].patch.js')
const { default: deleteHandler } =
  await import('../server/api/v1/cart/items/[id].delete.js')

function createEvent(headers = {}, extras = {}) {
  return {
    status: undefined,
    body: extras.body,
    params: extras.params,
    node: {
      req: {
        socket: { remoteAddress: '203.0.113.10' },
        headers: {
          origin: allowed,
          cookie: `${cookieName}=${sessionId}; shop_guest_session=${guestId}`,
          'x-csrf-token': csrfSecret,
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

function mutationCalls() {
  return fetchCalls.filter((call) => call.url.includes('/cart/items'))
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

describe('account cart mutation routes', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('sets no-store and posts with server-derived credentials', async () => {
    state.inspectStatus = 200
    state.mutationStatus = 200
    state.failMutation = false
    fetchCalls.length = 0
    const event = createEvent({}, { body: { productId, quantity: 2 } })
    const body = await postHandler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 200)
    assert.deepEqual(body, state.mutationBody)
    assert.equal(mutationCalls().length, 1)
    assert.deepEqual(mutationCalls()[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
      'content-type': 'application/json',
    })
    assert.equal(Object.hasOwn(mutationCalls()[0].headers, 'cookie'), false)
    assert.deepEqual(JSON.parse(mutationCalls()[0].body), {
      productId,
      quantity: 2,
    })
    assertHidden(body)
  })

  it('patches and deletes through the item id routes', async () => {
    fetchCalls.length = 0
    const patched = await patchHandler(
      createEvent({}, { body: { quantity: 4 }, params: { id: itemId } }),
    )
    const removed = await deleteHandler(
      createEvent({}, { params: { id: itemId } }),
    )

    assert.deepEqual(patched, state.mutationBody)
    assert.deepEqual(removed, state.mutationBody)
    assert.equal(mutationCalls()[0].method, 'PATCH')
    assert.equal(mutationCalls()[0].url, `${apiBase}/cart/items/${itemId}`)
    assert.deepEqual(JSON.parse(mutationCalls()[0].body), { quantity: 4 })
    assert.equal(mutationCalls()[1].method, 'DELETE')
    assert.equal(mutationCalls()[1].url, `${apiBase}/cart/items/${itemId}`)
    assert.equal(Object.hasOwn(mutationCalls()[1].headers, 'cookie'), false)
  })

  it('returns no_account_session when the account cookie is absent', async () => {
    fetchCalls.length = 0
    const event = createEvent(
      { cookie: `shop_guest_session=${guestId}` },
      {
        body: { productId, quantity: 1 },
      },
    )
    const body = await postHandler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'no_account_session' })
    assert.equal(mutationCalls().length, 0)
    assertHidden(body)
  })

  it('keeps invalid_session distinct from no_account_session', async () => {
    fetchCalls.length = 0
    state.inspectStatus = 401
    state.inspectBody = { code: 'invalid_session' }
    const event = createEvent({}, { body: { productId, quantity: 1 } })
    const body = await postHandler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'invalid_session' })
    assert.equal(mutationCalls().length, 0)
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
    const missingCsrf = createEvent(
      { 'x-csrf-token': undefined },
      { body: { productId, quantity: 1 } },
    )
    delete missingCsrf.node.req.headers['x-csrf-token']
    const csrfBody = await postHandler(missingCsrf)
    const badOrigin = createEvent(
      { origin: 'https://evil.example' },
      { body: { productId, quantity: 1 } },
    )
    const originBody = await postHandler(badOrigin)

    assert.equal(missingCsrf.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(missingCsrf.status, 403)
    assert.deepEqual(csrfBody, { code: 'forbidden' })
    assert.equal(badOrigin.status, 403)
    assert.deepEqual(originBody, { code: 'forbidden' })
    assert.equal(mutationCalls().length, 0)
  })

  it('maps transport failure to unavailable without retry', async () => {
    fetchCalls.length = 0
    state.failMutation = true
    const event = createEvent({}, { body: { productId, quantity: 1 } })
    const body = await postHandler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
    assert.equal(mutationCalls().length, 1)
    assertHidden(body)
    state.failMutation = false
  })
})
