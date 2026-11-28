import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'

const allowed = 'https://shop.example'
const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const csrfSecret = randomBytes(32).toString('base64url')
const apiBase = 'http://127.0.0.1:3001/api/v1'
const state = {
  fetchStatus: 200,
  fetchBody: { csrfSecret },
  failFetch: false,
}
const fetchCalls = []
const originalFetch = globalThis.fetch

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
  fetchCalls.push({ url: String(url), options })

  if (state.failFetch) {
    throw new Error('upstream unavailable')
  }

  return Response.json(state.fetchBody, { status: state.fetchStatus })
}

const { default: handler } =
  await import('../server/api/v1/auth/session/csrf.post.js')

function createEvent(headers = {}) {
  return {
    status: undefined,
    node: {
      req: {
        socket: { remoteAddress: '203.0.113.10' },
        headers: {
          origin: allowed,
          cookie: `mshop_session=${sessionId}`,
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

describe('session csrf route', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('sets no-store and returns only csrfSecret', async () => {
    state.fetchStatus = 200
    state.fetchBody = { csrfSecret }
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 200)
    assert.deepEqual(body, { csrfSecret })
    assert.equal(fetchCalls.length, 1)
    assert.equal(
      fetchCalls[0].url,
      `${apiBase}/internal/account-sessions/csrf/rotate`,
    )
    assert.deepEqual(JSON.parse(fetchCalls[0].options.body), {
      sessionHash: sha256Hex(sessionId),
    })
    assert.equal(JSON.stringify(body).includes(sessionId), false)
    assert.equal(JSON.stringify(body).includes(secret), false)
  })

  it('keeps Express uncalled when origin is rejected', async () => {
    fetchCalls.length = 0
    const event = createEvent({ origin: 'https://evil.example' })
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(fetchCalls.length, 0)
  })

  it('returns 401 without Express when the cookie is absent', async () => {
    fetchCalls.length = 0
    const event = createEvent({ cookie: undefined })
    delete event.node.req.headers.cookie
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'unauthorized' })
    assert.equal(fetchCalls.length, 0)
  })

  it('maps Express failures without returning a secret', async () => {
    state.fetchStatus = 429
    state.fetchBody = { code: 'rate_limited' }
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 429)
    assert.deepEqual(body, { code: 'rate_limited' })
    assert.equal(Object.hasOwn(body, 'csrfSecret'), false)
  })

  it('maps transport failure to unavailable', async () => {
    state.failFetch = true
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
  })
})
