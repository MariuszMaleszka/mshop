import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { logoutAccountSession } from '../src/account-session/logout-account-session.js'
import {
  createLoginChallengeValue,
  sha256Hex,
} from '../src/account-session/repository.js'
import { refreshAccountSession } from '../src/account-session/refresh-account-session.js'
import { rotateAccountSessionCsrf } from '../src/account-session/rotate-account-session-csrf.js'
import { handleRotateAccountSessionCsrf } from '../src/account-session/rotate-account-session-csrf-route.js'
import { registerLoginChallengeRoutes } from '../src/account-session/routes.js'
import { encryptToken } from '../src/account-session/token-cipher.js'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createLogger } from '../src/http/logger.js'
import { expiredAccessToken, futureAccessToken } from './helpers/test-jwt.js'

const key = randomBytes(32)
const rateLimitKey = randomBytes(32)
const bffSecret = randomBytes(32)
const bffSecretText = bffSecret.toString('base64')
const sessionId = createLoginChallengeValue()
const sessionHash = sha256Hex(sessionId)
const initialCsrf = createLoginChallengeValue()
const initialCsrfHash = sha256Hex(initialCsrf)
const userId = randomUUID()
const accessPlain = futureAccessToken(3600, { sub: userId })
const refreshPlain = 'refresh-token-value'
const oldRefresh = 'old-refresh-for-rotate-tests'

function sealed(plaintext) {
  return encryptToken(plaintext, key)
}

function createStore(initial = {}) {
  const access = sealed(accessPlain)
  const refresh = sealed(refreshPlain)
  const state = {
    present: true,
    refresh_state: 'ready',
    refresh_generation: null,
    refresh_started_at: null,
    refresh_token_hash: null,
    csrf_token_hash: initialCsrfHash,
    key_version: 1,
    user_id: userId,
    absolute_expires_at: new Date(Date.now() + 12 * 60 * 60 * 1000),
    idle_expires_at: new Date(Date.now() + 30 * 60 * 1000),
    access,
    refresh,
    rateAllowed: true,
    rateCount: 0,
    rotateOrder: [],
    inserts: 0,
    ...initial,
  }
  const calls = []
  const rotateWaiters = []

  return {
    state,
    calls,
    rotateWaiters,
    releaseRotateWaiters() {
      while (rotateWaiters.length > 0) {
        rotateWaiters.shift()()
      }
    },
    async query(sql, params) {
      calls.push({ sql, params })

      if (sql.includes('insert into public.auth_attempt_counters')) {
        if (state.rateThrow) {
          throw new Error('rate limit unavailable')
        }

        state.rateCount += 1
        if (state.rateAllowed === false || state.rateCount > 60) {
          return { rows: [] }
        }

        return {
          rows: [{ count: state.rateCount, window_start: new Date() }],
        }
      }

      if (
        sql.includes('select count, window_start') &&
        sql.includes('auth_attempt_counters')
      ) {
        return {
          rows: [{ count: 60, window_start: new Date() }],
        }
      }

      if (
        sql.includes('set csrf_token_hash = $2') &&
        sql.includes("refresh_state = 'ready'")
      ) {
        if (state.blockRotates === true) {
          await new Promise((resolve) => {
            rotateWaiters.push(resolve)
          })
        }

        if (
          !state.present ||
          state.refresh_state !== 'ready' ||
          state.absolute_expires_at <= new Date() ||
          state.idle_expires_at <= new Date()
        ) {
          return { rowCount: 0 }
        }

        state.csrf_token_hash = params[1]
        state.rotateOrder.push(params[1])
        return { rowCount: 1 }
      }

      if (
        sql.includes("refresh_state = 'pending'") &&
        sql.includes('refresh_started_at = now()') &&
        sql.includes("refresh_state = 'ready'")
      ) {
        if (
          !state.present ||
          state.refresh_state !== 'ready' ||
          state.absolute_expires_at <= new Date() ||
          state.idle_expires_at <= new Date()
        ) {
          return { rows: [] }
        }

        state.refresh_state = 'pending'
        state.refresh_generation = params[1]
        state.refresh_started_at = state.forceStartedAt ?? new Date()
        state.refresh_token_hash = params[2]
        return {
          rows: [
            {
              csrf_token_hash: state.csrf_token_hash,
              key_version: state.key_version,
              user_id: state.user_id,
            },
          ],
        }
      }

      if (
        sql.includes("refresh_state = 'ready'") &&
        sql.includes('refresh_generation = null') &&
        sql.includes('access_ciphertext = $4')
      ) {
        const generation = params[1]
        const started = state.refresh_started_at
        const fresh =
          state.present &&
          started instanceof Date &&
          started > new Date(Date.now() - 15_000) &&
          started <= new Date()

        if (
          !state.present ||
          state.refresh_state !== 'pending' ||
          state.refresh_generation !== generation ||
          !fresh ||
          state.absolute_expires_at <= new Date() ||
          state.idle_expires_at <= new Date()
        ) {
          return { rowCount: 0 }
        }

        state.refresh_state = 'ready'
        state.refresh_generation = null
        state.refresh_started_at = null
        state.refresh_token_hash = null
        state.csrf_token_hash = params[9]
        state.access = {
          ciphertext: params[3],
          nonce: params[4],
          tag: params[5],
          version: params[2],
        }
        state.refresh = {
          ciphertext: params[6],
          nonce: params[7],
          tag: params[8],
        }
        return { rowCount: 1 }
      }

      if (sql.includes("refresh_state = 'unknown'")) {
        return { rowCount: 0 }
      }

      if (
        sql.includes('delete from public.account_sessions') &&
        sql.includes('returning')
      ) {
        if (!state.present || params[0] !== sessionHash) {
          return { rows: [] }
        }

        const row = {
          refresh_state: state.refresh_state,
          key_version: state.key_version,
          access_ciphertext: state.access?.ciphertext ?? null,
          access_nonce: state.access?.nonce ?? null,
          access_tag: state.access?.tag ?? null,
        }
        state.present = false
        state.refresh_state = null
        return { rows: [row] }
      }

      if (
        sql.includes('idle_expires_at = greatest') &&
        sql.includes("refresh_state = 'ready'")
      ) {
        if (!state.present || state.refresh_state !== 'ready') {
          return { rowCount: 0 }
        }

        return { rowCount: 1 }
      }

      if (
        sql.includes('from public.account_sessions') &&
        sql.includes('select')
      ) {
        if (!state.present) {
          return { rows: [] }
        }

        if (sql.includes('absolute_expires_at > now()')) {
          const pendingFresh =
            state.refresh_state === 'pending' && state.refresh_started_at
              ? state.refresh_started_at > new Date()
                ? null
                : state.refresh_started_at > new Date(Date.now() - 15_000)
              : null

          return {
            rows: [
              {
                user_id: state.user_id,
                refresh_state: state.refresh_state,
                key_version: state.key_version,
                access_ciphertext: state.access?.ciphertext ?? null,
                access_nonce: state.access?.nonce ?? null,
                access_tag: state.access?.tag ?? null,
                refresh_ciphertext: state.refresh?.ciphertext ?? null,
                refresh_nonce: state.refresh?.nonce ?? null,
                refresh_tag: state.refresh?.tag ?? null,
                absolute_valid: state.absolute_expires_at > new Date(),
                idle_valid: state.idle_expires_at > new Date(),
                pending_fresh: pendingFresh,
              },
            ],
          }
        }

        return {
          rows: [
            {
              id_hash: sessionHash,
              user_id: state.user_id,
              refresh_state: state.refresh_state,
              csrf_token_hash: state.csrf_token_hash,
              key_version: state.key_version,
              access_ciphertext: state.access?.ciphertext ?? null,
              access_nonce: state.access?.nonce ?? null,
              access_tag: state.access?.tag ?? null,
              refresh_ciphertext: state.refresh?.ciphertext ?? null,
              refresh_nonce: state.refresh?.nonce ?? null,
              refresh_tag: state.refresh?.tag ?? null,
              absolute_expires_at: state.absolute_expires_at,
              idle_expires_at: state.idle_expires_at,
            },
          ],
        }
      }

      if (sql.includes('insert into public.account_sessions')) {
        state.inserts += 1
        return { rowCount: 1 }
      }

      throw new Error(`unexpected sql ${sql.slice(0, 80)}`)
    },
  }
}

function rotateInput(store, overrides = {}) {
  return {
    database: store,
    sessionHash,
    rateLimitKey,
    ...overrides,
  }
}

describe('rotateAccountSessionCsrf', () => {
  it('rotates a ready session to a new random csrf secret', async () => {
    const store = createStore()
    const accessBefore = store.state.access
    const refreshBefore = store.state.refresh
    const absoluteBefore = store.state.absolute_expires_at.getTime()
    const idleBefore = store.state.idle_expires_at.getTime()
    const result = await rotateAccountSessionCsrf(rotateInput(store))

    assert.equal(result.status, 'ready')
    assert.notEqual(result.csrfSecret, initialCsrf)
    assert.equal(store.state.csrf_token_hash, sha256Hex(result.csrfSecret))
    assert.equal(store.state.access, accessBefore)
    assert.equal(store.state.refresh, refreshBefore)
    assert.equal(store.state.absolute_expires_at.getTime(), absoluteBefore)
    assert.equal(store.state.idle_expires_at.getTime(), idleBefore)
    assert.equal(store.state.refresh_state, 'ready')
  })

  it('rejects the old csrf secret for logout after rotation', async () => {
    const store = createStore()
    const rotated = await rotateAccountSessionCsrf(rotateInput(store))
    assert.equal(rotated.status, 'ready')

    const oldLogout = await logoutAccountSession(
      {
        database: store,
        sessionHash,
        csrfSecret: initialCsrf,
        key,
        supabaseUrl: 'http://127.0.0.1:54321',
        anonKey: 'anon-key',
      },
      { revokeSession: async () => ({ outcome: 'revoked' }) },
    )

    assert.equal(oldLogout.status, 'invalid_csrf')
    assert.equal(store.state.present, true)
  })

  it('accepts the new csrf secret for logout after rotation', async () => {
    const store = createStore()
    const rotated = await rotateAccountSessionCsrf(rotateInput(store))
    const logout = await logoutAccountSession(
      {
        database: store,
        sessionHash,
        csrfSecret: rotated.csrfSecret,
        key,
        supabaseUrl: 'http://127.0.0.1:54321',
        anonKey: 'anon-key',
      },
      { revokeSession: async () => ({ outcome: 'revoked' }) },
    )

    assert.equal(logout.status, 'logged_out')
    assert.equal(store.state.present, false)
  })

  it('keeps only the last hash when two ready rotations race', async () => {
    const store = createStore({ blockRotates: true })

    const firstPromise = rotateAccountSessionCsrf(rotateInput(store))
    const secondPromise = rotateAccountSessionCsrf(rotateInput(store))

    for (let i = 0; i < 100 && store.rotateWaiters.length < 2; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    assert.equal(store.rotateWaiters.length, 2)
    store.releaseRotateWaiters()
    const results = await Promise.all([firstPromise, secondPromise])

    assert.equal(results[0].status, 'ready')
    assert.equal(results[1].status, 'ready')
    assert.notEqual(results[0].csrfSecret, results[1].csrfSecret)
    assert.equal(store.state.rotateOrder.length, 2)
    assert.equal(
      store.state.csrf_token_hash,
      store.state.rotateOrder[store.state.rotateOrder.length - 1],
    )

    const matching = results.filter(
      (result) => sha256Hex(result.csrfSecret) === store.state.csrf_token_hash,
    )
    assert.equal(matching.length, 1)

    const stale = results.find(
      (result) => sha256Hex(result.csrfSecret) !== store.state.csrf_token_hash,
    )
    const staleLogout = await logoutAccountSession(
      {
        database: store,
        sessionHash,
        csrfSecret: stale.csrfSecret,
        key,
        supabaseUrl: 'http://127.0.0.1:54321',
        anonKey: 'anon-key',
      },
      { revokeSession: async () => ({ outcome: 'revoked' }) },
    )
    assert.equal(staleLogout.status, 'invalid_csrf')

    const validLogout = await logoutAccountSession(
      {
        database: store,
        sessionHash,
        csrfSecret: matching[0].csrfSecret,
        key,
        supabaseUrl: 'http://127.0.0.1:54321',
        anonKey: 'anon-key',
      },
      { revokeSession: async () => ({ outcome: 'revoked' }) },
    )
    assert.equal(validLogout.status, 'logged_out')
  })

  it('returns pending without rotating when refresh is in flight', async () => {
    const store = createStore({
      refresh_state: 'pending',
      refresh_generation: randomUUID(),
      refresh_started_at: new Date(),
      refresh_token_hash: sha256Hex(oldRefresh),
    })
    const before = store.state.csrf_token_hash
    const result = await rotateAccountSessionCsrf(rotateInput(store))

    assert.equal(result.status, 'pending')
    assert.equal(store.state.csrf_token_hash, before)
    assert.equal(Object.hasOwn(result, 'csrfSecret'), false)
  })

  it('maps unknown, stale pending, missing, and expired sessions to invalid outcomes', async () => {
    const unknown = await rotateAccountSessionCsrf(
      rotateInput(
        createStore({ refresh_state: 'unknown', access: null, refresh: null }),
      ),
    )
    const stale = await rotateAccountSessionCsrf(
      rotateInput(
        createStore({
          refresh_state: 'pending',
          refresh_generation: randomUUID(),
          refresh_started_at: new Date(Date.now() - 20_000),
          refresh_token_hash: sha256Hex(oldRefresh),
        }),
      ),
    )
    const missing = await rotateAccountSessionCsrf(
      rotateInput(createStore({ present: false })),
    )
    const expired = await rotateAccountSessionCsrf(
      rotateInput(
        createStore({
          idle_expires_at: new Date(Date.now() - 1000),
        }),
      ),
    )

    assert.equal(unknown.status, 'unknown')
    assert.equal(stale.status, 'stale_pending')
    assert.equal(missing.status, 'not_found')
    assert.equal(expired.status, 'expired')
    assert.equal(Object.hasOwn(unknown, 'csrfSecret'), false)
    assert.equal(Object.hasOwn(stale, 'csrfSecret'), false)
    assert.equal(Object.hasOwn(missing, 'csrfSecret'), false)
    assert.equal(Object.hasOwn(expired, 'csrfSecret'), false)
  })

  it('does not rotate when the rate limiter denies the attempt', async () => {
    const store = createStore({ rateAllowed: false })
    const before = store.state.csrf_token_hash
    const result = await rotateAccountSessionCsrf(rotateInput(store))

    assert.equal(result.status, 'rate_limited')
    assert.equal(store.state.csrf_token_hash, before)
    assert.equal(
      store.calls.some((call) => call.sql.includes('set csrf_token_hash')),
      false,
    )
  })

  it('does not rotate when the rate limiter fails', async () => {
    const store = createStore({ rateThrow: true })
    const before = store.state.csrf_token_hash

    await assert.rejects(
      () => rotateAccountSessionCsrf(rotateInput(store)),
      (error) =>
        error?.name === 'RotateAccountSessionCsrfError' &&
        error.code === 'unavailable',
    )
    assert.equal(store.state.csrf_token_hash, before)
  })

  it('lets refresh capture the rotated hash when rotation finishes first', async () => {
    const store = createStore({
      access: sealed(expiredAccessToken(120, { sub: userId })),
      refresh: sealed(oldRefresh),
    })
    const rotated = await rotateAccountSessionCsrf(rotateInput(store))
    assert.equal(rotated.status, 'ready')

    const lateAccess = futureAccessToken(3600, { sub: userId })
    const refreshed = await refreshAccountSession(
      {
        database: store,
        sessionHash,
        key,
        rateLimitKey,
        supabaseUrl: 'http://127.0.0.1:54321',
        anonKey: 'anon-key',
        userId,
        accessToken: expiredAccessToken(120, { sub: userId }),
        refreshToken: oldRefresh,
        keyVersion: 1,
      },
      {
        refreshAuth: async () => ({
          accessToken: lateAccess,
          refreshToken: 'new-refresh-after-rotate',
          userId,
        }),
        revokeSession: async () => ({ outcome: 'revoked' }),
      },
    )

    assert.equal(refreshed.status, 'ready')
    assert.equal(store.state.csrf_token_hash, sha256Hex(rotated.csrfSecret))
    assert.equal(store.state.inserts, 0)
  })

  it('does not change csrf while refresh is pending', async () => {
    const store = createStore({
      access: sealed(expiredAccessToken(120, { sub: userId })),
      refresh: sealed(oldRefresh),
    })
    let releaseAuth
    const authGate = new Promise((resolve) => {
      releaseAuth = resolve
    })

    const refreshPromise = refreshAccountSession(
      {
        database: store,
        sessionHash,
        key,
        rateLimitKey,
        supabaseUrl: 'http://127.0.0.1:54321',
        anonKey: 'anon-key',
        userId,
        accessToken: expiredAccessToken(120, { sub: userId }),
        refreshToken: oldRefresh,
        keyVersion: 1,
      },
      {
        refreshAuth: async () => {
          await authGate
          return {
            accessToken: futureAccessToken(3600, { sub: userId }),
            refreshToken: 'late-refresh',
            userId,
          }
        },
        revokeSession: async () => ({ outcome: 'revoked' }),
      },
    )

    for (let i = 0; i < 50 && store.state.refresh_state !== 'pending'; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    assert.equal(store.state.refresh_state, 'pending')
    const hashDuringPending = store.state.csrf_token_hash
    const rotateResult = await rotateAccountSessionCsrf(rotateInput(store))

    assert.equal(rotateResult.status, 'pending')
    assert.equal(store.state.csrf_token_hash, hashDuringPending)

    releaseAuth()
    await refreshPromise
  })
})

describe('handleRotateAccountSessionCsrf', () => {
  it('returns only csrfSecret on success and maps failures', async () => {
    const ready = await handleRotateAccountSessionCsrf(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          'x-mshop-client-ip': '203.0.113.10',
          'x-mshop-internal-secret': bffSecretText,
        },
        body: { sessionHash },
      },
      {
        bffInternalSecret: bffSecret,
        bffTrustedPeers: ['127.0.0.1', '::1'],
        rateLimitHmacKey: rateLimitKey,
        rotateAccountSessionCsrf: async () => ({
          status: 'ready',
          csrfSecret: createLoginChallengeValue(),
        }),
      },
    )
    const pending = await handleRotateAccountSessionCsrf(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          'x-mshop-client-ip': '203.0.113.10',
          'x-mshop-internal-secret': bffSecretText,
        },
        body: { sessionHash },
      },
      {
        bffInternalSecret: bffSecret,
        bffTrustedPeers: ['127.0.0.1', '::1'],
        rotateAccountSessionCsrf: async () => ({ status: 'pending' }),
      },
    )
    const badBody = await handleRotateAccountSessionCsrf(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          'x-mshop-client-ip': '203.0.113.10',
          'x-mshop-internal-secret': bffSecretText,
        },
        body: { sessionHash, extra: true },
      },
      {
        bffInternalSecret: bffSecret,
        bffTrustedPeers: ['127.0.0.1', '::1'],
      },
    )

    assert.equal(ready.status, 200)
    assert.equal(Object.keys(ready.body).length, 1)
    assert.equal(typeof ready.body.csrfSecret, 'string')
    assert.equal(pending.status, 503)
    assert.deepEqual(pending.body, { code: 'session_pending' })
    assert.equal(badBody.status, 400)
    assert.deepEqual(badBody.body, { code: 'invalid_request' })
  })

  it('sets no-store and rejects untrusted peers before rotation', async () => {
    const store = createStore()
    const app = createApp(
      loadConfig({ NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:3000' }),
      {
        logger: createLogger({ nodeEnv: 'test' }),
        registerRoutes(router) {
          registerLoginChallengeRoutes(router, {
            database: store,
            bffInternalSecret: bffSecret,
            bffTrustedPeers: ['127.0.0.1', '::1'],
            rateLimitHmacKey: rateLimitKey,
            sessionTokenKey: key,
          })
        },
      },
    )
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    })
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    try {
      const forbidden = await fetch(
        `http://127.0.0.1:${port}/api/v1/internal/account-sessions/csrf/rotate`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mshop-client-ip': '203.0.113.10',
            'x-mshop-internal-secret': 'wrong-secret',
          },
          body: JSON.stringify({ sessionHash }),
        },
      )
      const forbiddenBody = await forbidden.json()

      assert.equal(forbidden.status, 403)
      assert.deepEqual(forbiddenBody, { code: 'forbidden' })
      assert.equal(store.state.csrf_token_hash, initialCsrfHash)

      const ok = await fetch(
        `http://127.0.0.1:${port}/api/v1/internal/account-sessions/csrf/rotate`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mshop-client-ip': '203.0.113.10',
            'x-mshop-internal-secret': bffSecretText,
          },
          body: JSON.stringify({ sessionHash }),
        },
      )
      const okBody = await ok.json()

      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('cache-control'), 'no-store')
      assert.equal(Object.keys(okBody).length, 1)
      assert.equal(store.state.csrf_token_hash, sha256Hex(okBody.csrfSecret))
      assert.equal(JSON.stringify(okBody).includes(sessionHash), false)
      assert.equal(JSON.stringify(okBody).includes(bffSecretText), false)
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it('maps limiter infrastructure failures without rotating', async () => {
    const store = createStore({ rateThrow: true })
    const before = store.state.csrf_token_hash
    const result = await handleRotateAccountSessionCsrf(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          'x-mshop-client-ip': '203.0.113.10',
          'x-mshop-internal-secret': bffSecretText,
        },
        body: { sessionHash },
      },
      {
        database: store,
        bffInternalSecret: bffSecret,
        bffTrustedPeers: ['127.0.0.1', '::1'],
        rateLimitHmacKey: rateLimitKey,
      },
    )

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { code: 'unavailable' })
    assert.equal(store.state.csrf_token_hash, before)
  })
})
