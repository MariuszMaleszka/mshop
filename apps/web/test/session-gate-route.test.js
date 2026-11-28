import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'

const allowed = 'https://shop.example'
const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const userId = randomUUID()
const accessToken = 'access-token-should-not-leak'
const refreshToken = 'refresh-token-should-not-leak'
const apiBase = 'http://127.0.0.1:3001/api/v1'
const state = {
  fetchStatus: 200,
  fetchBody: {
    status: 'ready',
    userId,
    accessToken,
    refreshToken,
    keyVersion: 1,
  },
  failFetch: false,
}
const fetchCalls = []
const originalFetch = globalThis.fetch

globalThis.defineEventHandler = (handler) => handler
globalThis.setResponseHeader = (event, name, value) => {
  event.node.res.setHeader(name, value)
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
  await import('../server/api/v1/auth/session.get.js')

function createEvent(headers = {}) {
  return {
    status: undefined,
    node: {
      req: {
        socket: { remoteAddress: '203.0.113.10' },
        headers: {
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

describe('session gate route', () => {
  after(() => {
    globalThis.fetch = originalFetch
  })

  it('sets no-store and returns only ready without secrets', async () => {
    state.fetchStatus = 200
    state.failFetch = false
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 200)
    assert.equal(event.node.res.getHeader('cache-control'), 'no-store')
    assert.deepEqual(body, { code: 'ready' })
    assert.equal(JSON.stringify(body).includes(accessToken), false)
    assert.equal(JSON.stringify(body).includes(refreshToken), false)
    assert.equal(fetchCalls.length, 1)
  })

  it('returns 401 without Express when the cookie is absent', async () => {
    fetchCalls.length = 0
    const event = createEvent({ cookie: undefined })
    delete event.node.req.headers.cookie
    const body = await handler(event)

    assert.equal(event.status, 401)
    assert.deepEqual(body, { code: 'invalid_session' })
    assert.equal(fetchCalls.length, 0)
  })

  it('maps transport failure to unavailable without secrets', async () => {
    state.failFetch = true
    fetchCalls.length = 0
    const event = createEvent()
    const body = await handler(event)

    assert.equal(event.status, 503)
    assert.deepEqual(body, { code: 'unavailable' })
    assert.equal(JSON.stringify(body).includes(accessToken), false)
  })
})
