import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { logoutAccount } from '../server/utils/account-logout.js'

const allowed = 'https://shop.example'
const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const csrfSecret = randomBytes(32).toString('base64url')
const wrongCsrf = randomBytes(32).toString('base64url')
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
    csrfToken: csrfSecret,
    request: request(),
    allowedOrigin: allowed,
    secret,
    apiBase,
    nodeEnv: 'test',
    ...overrides,
  }
}

function transport(status = 200, body = { code: 'logged_out' }) {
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

describe('account logout', () => {
  it('calls Express with session hash and csrf, then clears the session cookie', async () => {
    const bridge = transport()
    const result = await logoutAccount({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(bridge.calls.length, 1)
    assert.equal(
      bridge.calls[0].url,
      `${apiBase}/internal/account-sessions/logout`,
    )
    assert.deepEqual(bridge.calls[0].body, {
      sessionHash,
      csrfSecret,
    })
    assert.equal(bridge.calls[0].options.headers[internalSecretHeader], secret)
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { code: 'logged_out' })
    assert.equal(result.clearSession, true)
    assert.equal(result.sessionCookie.name, 'mshop_session')
    assert.deepEqual(result.sessionCookie.options, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    })
    assert.equal(Object.hasOwn(result.sessionCookie.options, 'domain'), false)
    assert.equal(JSON.stringify(result.body).includes(sessionId), false)
    assert.equal(JSON.stringify(result.body).includes(csrfSecret), false)
    assert.equal(JSON.stringify(result.body).includes(sessionHash), false)
    assert.equal(JSON.stringify(result.body).includes(secret), false)
  })

  it('returns idempotent success when the session cookie is absent', async () => {
    const bridge = transport()
    const result = await logoutAccount({
      ...input({ cookieHeader: undefined }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { code: 'logged_out' })
    assert.equal(result.clearSession, false)
    assert.equal(bridge.calls.length, 0)
  })

  it('rejects an invalid origin without clearing the cookie or calling Express', async () => {
    const bridge = transport()
    const result = await logoutAccount({
      ...input({ origin: 'https://evil.example' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { code: 'forbidden' })
    assert.equal(result.clearSession, false)
    assert.equal(bridge.calls.length, 0)
  })

  it('rejects an invalid csrf token without clearing or calling Express', async () => {
    const bridge = transport()
    const missing = await logoutAccount({
      ...input({ csrfToken: undefined }),
      fetchImpl: bridge.fetch,
    })
    const malformed = await logoutAccount({
      ...input({ csrfToken: 'not-a-secret' }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(missing.status, 403)
    assert.equal(malformed.status, 403)
    assert.equal(missing.clearSession, false)
    assert.equal(malformed.clearSession, false)
    assert.equal(bridge.calls.length, 0)
    assert.equal(JSON.stringify(missing.body).includes(wrongCsrf), false)
  })

  it('keeps the cookie when Express returns 403', async () => {
    const bridge = transport(403, { code: 'invalid_csrf' })
    const result = await logoutAccount({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(bridge.calls.length, 1)
    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { code: 'forbidden' })
    assert.equal(result.clearSession, false)
    assert.equal(JSON.stringify(result.body).includes('invalid_csrf'), false)
  })

  it('clears the cookie when Express returns 5xx', async () => {
    const bridge = transport(503, { code: 'unavailable' })
    const result = await logoutAccount({
      ...input(),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(result.clearSession, true)
    assert.equal(result.sessionCookie.name, 'mshop_session')
    assert.equal(JSON.stringify(result.body).includes(secret), false)
  })

  it('clears the cookie on transport failure without leaking details', async () => {
    const result = await logoutAccount({
      ...input(),
      fetchImpl: async () => {
        throw new Error(`connect failed ${secret} ${csrfSecret}`)
      },
    })

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(result.clearSession, true)
    assert.equal(JSON.stringify(result).includes(secret), false)
    assert.equal(JSON.stringify(result).includes(csrfSecret), false)
    assert.equal(JSON.stringify(result).includes(sessionId), false)
  })

  it('uses production cookie names when clearing', async () => {
    const bridge = transport()
    const result = await logoutAccount({
      ...input({
        nodeEnv: 'production',
        cookieHeader: `__Host-mshop_session=${sessionId}`,
      }),
      fetchImpl: bridge.fetch,
    })

    assert.equal(result.clearSession, true)
    assert.equal(result.sessionCookie.name, '__Host-mshop_session')
    assert.equal(result.sessionCookie.options.secure, true)
    assert.equal(result.sessionCookie.options.sameSite, 'lax')
    assert.equal(result.sessionCookie.options.path, '/')
    assert.equal(Object.hasOwn(result.sessionCookie.options, 'domain'), false)
  })
})
