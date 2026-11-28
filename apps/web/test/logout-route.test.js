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
  fetchBody: { code: 'logged_out' },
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
globalThis.deleteCookie = (event, name, options) => {
  event.cleared.push({ name, options })
}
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
  await import('../server/api/v1/auth/logout.post.js')

function createEvent(headers = {}) {
  return {
    status: undefined,
    cleared: [],
    node: {
      req: {
        socket: { remoteAddress: '203.0.113.10' },
        headers: {
          origin: allowed,
          cookie: `mshop_session=${sessionId}`,
          'x-csrf-token': csrfSecret,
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

describe('logout route', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('sets no-store, clears the session cookie, and hides secrets', async () => {
    state.fetchStatus = 200
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.equal(event.status, 200)
    assert.deepEqual(body, { code: 'logged_out' })
    assert.equal(event.cleared.length, 1)
    assert.equal(event.cleared[0].name, 'mshop_session')
    assert.equal(event.cleared[0].options.path, '/')
    assert.equal(fetchCalls.length, 1)
    assert.equal(
      fetchCalls[0].url,
      `${apiBase}/internal/account-sessions/logout`,
    )
    assert.deepEqual(JSON.parse(fetchCalls[0].options.body), {
      sessionHash: sha256Hex(sessionId),
      csrfSecret,
    })
    assert.equal(JSON.stringify(body).includes(sessionId), false)
    assert.equal(JSON.stringify(body).includes(csrfSecret), false)
    assert.equal(JSON.stringify(body).includes(secret), false)
  })

  it('keeps the cookie when origin is rejected', async () => {
    fetchCalls.length = 0
    const event = createEvent({ origin: 'https://evil.example' })
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(event.cleared.length, 0)
    assert.equal(fetchCalls.length, 0)
  })

  it('keeps the cookie when csrf is missing', async () => {
    fetchCalls.length = 0
    const event = createEvent({ 'x-csrf-token': undefined })
    delete event.node.req.headers['x-csrf-token']
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(event.cleared.length, 0)
    assert.equal(fetchCalls.length, 0)
  })

  it('keeps the cookie when Express returns 403', async () => {
    state.fetchStatus = 403
    state.fetchBody = { code: 'invalid_csrf' }
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 403)
    assert.deepEqual(body, { code: 'forbidden' })
    assert.equal(event.cleared.length, 0)
    assert.equal(fetchCalls.length, 1)
  })

  it('clears the cookie when Express returns 5xx', async () => {
    state.fetchStatus = 503
    state.fetchBody = { code: 'unavailable' }
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
    assert.equal(event.cleared.length, 1)
    assert.equal(event.cleared[0].name, 'mshop_session')
  })

  it('clears the cookie on transport failure', async () => {
    state.failFetch = true
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
    assert.equal(event.cleared.length, 1)
  })

  it('returns success without Express when the cookie is absent', async () => {
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent({ cookie: undefined })
    delete event.node.req.headers.cookie
    const body = await handler(event)

    assert.equal(event.status, 200)
    assert.deepEqual(body, { code: 'logged_out' })
    assert.equal(event.cleared.length, 0)
    assert.equal(fetchCalls.length, 0)
  })
})
