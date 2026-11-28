import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  accountSessionGateDecision,
  runAdminSessionGate,
} from '../app/modules/account-login/session-gate.js'
import { sha256Hex } from '../../api/src/account-session/repository.js'
import { accountSessionCookieName } from '../server/utils/account-login.js'
import { gateAccountSession } from '../server/utils/account-session-gate.js'

const secret = randomBytes(32).toString('base64')
const sessionId = randomBytes(32).toString('base64url')
const userId = randomUUID()
const accessToken = 'access-token-value'
const refreshToken = 'refresh-token-value'
const apiBase = 'http://127.0.0.1:3001/api/v1'

describe('account session gate', () => {
  it('returns ready without tokens when inspect succeeds', async () => {
    const calls = []
    const result = await gateAccountSession({
      request: requestWithCookie(),
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl: async (url, options) => {
        calls.push({ url: String(url), body: JSON.parse(options.body) })
        return jsonResponse(200, {
          status: 'ready',
          userId,
          accessToken,
          refreshToken,
          keyVersion: 1,
        })
      },
    })

    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { code: 'ready' })
    assert.equal(JSON.stringify(result).includes(accessToken), false)
    assert.equal(JSON.stringify(result).includes(refreshToken), false)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${apiBase}/internal/account-sessions/inspect`)
    assert.deepEqual(calls[0].body, { sessionHash: sha256Hex(sessionId) })
  })

  it('maps absent cookie to invalid_session without Express', async () => {
    let called = false
    const result = await gateAccountSession({
      request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl: async () => {
        called = true
        return jsonResponse(200, {})
      },
    })

    assert.equal(called, false)
    assert.equal(result.status, 401)
    assert.deepEqual(result.body, { code: 'invalid_session' })
  })

  it('maps inspect failures without redirecting infrastructure codes to login', async () => {
    const invalid = await gateAccountSession({
      request: requestWithCookie(),
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl: async () => jsonResponse(401, { code: 'invalid_session' }),
    })
    const pending = await gateAccountSession({
      request: requestWithCookie(),
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl: async () => jsonResponse(503, { code: 'session_pending' }),
    })
    const limited = await gateAccountSession({
      request: requestWithCookie(),
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl: async () => jsonResponse(429, { code: 'rate_limited' }),
    })
    const down = await gateAccountSession({
      request: requestWithCookie(),
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl: async () => {
        throw new Error('network')
      },
    })

    assert.equal(invalid.status, 401)
    assert.equal(pending.status, 503)
    assert.equal(limited.status, 429)
    assert.equal(down.status, 503)
    assert.equal(accountSessionGateDecision(401), 'login')
    assert.equal(accountSessionGateDecision(503), 'allow')
    assert.equal(accountSessionGateDecision(429), 'allow')
    assert.equal(accountSessionGateDecision(0), 'allow')
  })

  it('runAdminSessionGate maps ready, 401, 503, and transport without secrets', async () => {
    const ready = await runAdminSessionGate(async () => ({ code: 'ready' }))
    const missing = await runAdminSessionGate(async () => {
      throw { statusCode: 401, data: { code: 'invalid_session' } }
    })
    const down = await runAdminSessionGate(async () => {
      throw { statusCode: 503, data: { code: 'unavailable' } }
    })
    const transport = await runAdminSessionGate(async () => {
      throw new TypeError('fetch failed')
    })

    assert.equal(ready, 'allow')
    assert.equal(missing, 'login')
    assert.equal(down, 'allow')
    assert.equal(transport, 'allow')
  })

  it('reuses one inspect per request through readAccountSession cache', async () => {
    let inspects = 0
    const request = requestWithCookie()
    const fetchImpl = async () => {
      inspects += 1
      return jsonResponse(200, {
        status: 'ready',
        userId,
        accessToken,
        refreshToken,
        keyVersion: 1,
      })
    }

    const first = await gateAccountSession({
      request,
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl,
    })
    const second = await gateAccountSession({
      request,
      runtimeConfig: runtimeConfig(),
      nodeEnv: 'development',
      fetchImpl,
    })

    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(inspects, 1)
  })
})

function runtimeConfig() {
  return {
    bffInternalSecret: secret,
    public: { apiBase },
  }
}

function requestWithCookie() {
  return {
    headers: {
      cookie: `${accountSessionCookieName('development')}=${sessionId}`,
    },
    socket: { remoteAddress: '127.0.0.1' },
  }
}

function jsonResponse(status, body) {
  return {
    status,
    async json() {
      return body
    },
  }
}
