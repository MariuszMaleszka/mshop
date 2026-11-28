import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { bootstrapAccountSessionCsrf } from '../server/utils/account-session-csrf.js'

const allowed = 'https://shop.example'
const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const csrfSecret = randomBytes(32).toString('base64url')
const apiBase = 'http://127.0.0.1:3001/api/v1'
const sessionHash = sha256Hex(sessionId)
const internalSecretHeader = 'x-mshop-internal-secret'

function request(remoteAddress = '203.0.113.10') {
  return { socket: { remoteAddress } }
}

function input(overrides = {}) {
  return {
    origin: allowed,
    cookieHeader: `mshop_session=${sessionId}`,
    request: request(),
    allowedOrigin: allowed,
    secret,
    apiBase,
    nodeEnv: 'test',
    ...overrides,
  }
}

function transport(status = 200, body = { csrfSecret }) {
  const calls = []

  return {
    calls,
    async fetch(url, options) {
      calls.push({
        url,
        options,
        body: options.body ? JSON.parse(options.body) : null,
      })
      return Response.json(body, { status })
    },
  }
}

describe('account session csrf bootstrap', () => {
  it('calls Express rotate and returns only the csrf secret', async () => {
    const bridge = transport()
    const result = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(bridge.calls.length, 1)
    assert.equal(
      bridge.calls[0].url,
      `${apiBase}/internal/account-sessions/csrf/rotate`,
    )
    assert.deepEqual(bridge.calls[0].body, { sessionHash })
    assert.equal(bridge.calls[0].options.headers[internalSecretHeader], secret)
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { csrfSecret })
    assert.equal(JSON.stringify(result.body).includes(sessionId), false)
    assert.equal(JSON.stringify(result.body).includes(sessionHash), false)
    assert.equal(JSON.stringify(result.body).includes(secret), false)
  })

  it('returns 401 without calling Express when the session cookie is absent', async () => {
    const bridge = transport()
    const result = await bootstrapAccountSessionCsrf({
      ...input({ cookieHeader: undefined }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'unauthorized' })
    assert.equal(bridge.calls.length, 0)
  })

  it('rejects an invalid origin without calling Express', async () => {
    const bridge = transport()
    const result = await bootstrapAccountSessionCsrf({
      ...input({ origin: 'https://evil.example' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { code: 'forbidden' })
    assert.equal(bridge.calls.length, 0)
  })

  it('maps Express 401, 429, and 503 without returning a secret', async () => {
    const unauthorized = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: transport(401, { code: 'invalid_session' }).fetch,
    })
    const limited = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: transport(429, { code: 'rate_limited' }).fetch,
    })
    const pending = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: transport(503, { code: 'session_pending' }).fetch,
    })
    const unavailable = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: transport(503, { code: 'unavailable' }).fetch,
    })

    assert.equal(unauthorized.status, 401)
    assert.deepEqual(unauthorized.body, { code: 'invalid_session' })
    assert.equal(limited.status, 429)
    assert.deepEqual(limited.body, { code: 'rate_limited' })
    assert.equal(pending.status, 503)
    assert.deepEqual(pending.body, { code: 'session_pending' })
    assert.equal(unavailable.status, 503)
    assert.deepEqual(unavailable.body, { code: 'unavailable' })
    assert.equal(Object.hasOwn(unauthorized.body, 'csrfSecret'), false)
    assert.equal(Object.hasOwn(limited.body, 'csrfSecret'), false)
    assert.equal(Object.hasOwn(pending.body, 'csrfSecret'), false)
  })

  it('returns a controlled error on transport failure', async () => {
    const result = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: async () => {
        throw new Error(`connect failed ${secret}`)
      },
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(JSON.stringify(result).includes(secret), false)
  })

  it('rejects an invalid Express success body without exposing secrets', async () => {
    const result = await bootstrapAccountSessionCsrf({
      ...input(),
      fetchImpl: transport(200, {
        csrfSecret,
        accessToken: 'access-should-not-leak',
      }).fetch,
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(JSON.stringify(result.body).includes(csrfSecret), false)
    assert.equal(
      JSON.stringify(result.body).includes('access-should-not-leak'),
      false,
    )
  })
})
