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
const guestId = randomBytes(32).toString('hex')
const apiBase = 'http://127.0.0.1:3001/api/v1'
const cookieName = accountSessionCookieName(process.env.NODE_ENV)
const sessionHash = sha256Hex(sessionId)
const state = {
  inspectStatus: 200,
  inspectBody: null,
  mergeStatus: 200,
  mergeBody: { data: { id: 'cart-1', items: [] }, meta: {} },
  failMerge: false,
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

globalThis.defineEventHandler = (handler) => handler
globalThis.setResponseHeader = (event, name, value) => {
  event.node.res.setHeader(name, value)
}
globalThis.getRequestHeader = (event, name) =>
  event.node.req.headers[String(name).toLowerCase()]
globalThis.setResponseStatus = (event, status) => {
  event.status = status
}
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

  if (state.failMerge) {
    throw new Error('upstream unavailable')
  }

  return Response.json(state.mergeBody, { status: state.mergeStatus })
}

const { default: handler } = await import('../server/api/v1/cart/merge.post.js')

function createEvent(headers = {}) {
  return {
    status: undefined,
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

function mergeCalls() {
  return fetchCalls.filter((call) => call.url.endsWith('/cart/merge'))
}

describe('cart merge route', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('sets no-store and merges with server-derived credentials', async () => {
    state.inspectStatus = 200
    state.mergeStatus = 200
    state.failMerge = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 200)
    assert.deepEqual(body, { code: 'processed' })
    assert.equal(mergeCalls().length, 1)
    assert.deepEqual(mergeCalls()[0].headers, {
      authorization: `Bearer ${accessToken}`,
      'x-csrf-token': csrfSecret,
      'x-mshop-account-session-hash': sessionHash,
      cookie: `shop_guest_session=${guestId}`,
    })
    assert.equal(JSON.stringify(body).includes(accessToken), false)
    assert.equal(JSON.stringify(body).includes(csrfSecret), false)
    assert.equal(JSON.stringify(body).includes(sessionHash), false)
    assert.equal(JSON.stringify(body).includes(sessionId), false)
    assert.equal(JSON.stringify(body).includes(browserToken), false)
  })

  it('rejects an invalid origin without calling the helper upstream', async () => {
    fetchCalls.length = 0
    const event = createEvent({ origin: 'https://evil.example' })
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(fetchCalls.length, 0)
  })

  it('returns 401 when the account cookie is missing', async () => {
    fetchCalls.length = 0
    const event = createEvent({ cookie: undefined })
    delete event.node.req.headers.cookie
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'unauthorized' })
    assert.equal(fetchCalls.length, 0)
  })

  it('rejects missing csrf without upstream calls', async () => {
    fetchCalls.length = 0
    const event = createEvent({ 'x-csrf-token': undefined })
    delete event.node.req.headers['x-csrf-token']
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(fetchCalls.length, 0)
  })

  it('rejects malformed csrf without upstream calls', async () => {
    fetchCalls.length = 0
    const event = createEvent({ 'x-csrf-token': 'not-a-secret' })
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(fetchCalls.length, 0)
  })

  it('does not let request body override userId, sessionHash, or bearer', async () => {
    state.inspectStatus = 200
    state.mergeStatus = 200
    state.failMerge = false
    fetchCalls.length = 0
    const event = createEvent()
    event.node.req.body = {
      userId: 'attacker-user',
      sessionHash: 'f'.repeat(64),
      authorization: `Bearer ${browserToken}`,
      accessToken: browserToken,
    }
    const body = await handler(event)

    assert.equal(event.status, 200)
    assert.deepEqual(body, { code: 'processed' })
    assert.equal(mergeCalls().length, 1)
    assert.equal(mergeCalls()[0].headers.authorization, `Bearer ${accessToken}`)
    assert.equal(
      mergeCalls()[0].headers['x-mshop-account-session-hash'],
      sessionHash,
    )
    assert.equal(mergeCalls()[0].body, undefined)
  })
})
