import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  createLoginChallengeValue,
  sha256Hex,
} from '../src/account-session/repository.js'
import { logoutAccountSession } from '../src/account-session/logout-account-session.js'
import { handleLogoutAccountSession } from '../src/account-session/logout-account-session-route.js'
import { refreshAccountSession } from '../src/account-session/refresh-account-session.js'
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
const csrfSecret = createLoginChallengeValue()
const csrfHash = sha256Hex(csrfSecret)
const wrongCsrf = createLoginChallengeValue()
const userId = randomUUID()
const accessPlain = futureAccessToken(3600, { sub: userId })
const refreshPlain = 'refresh-token-value'
const oldRefresh = 'old-refresh-token-value'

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
    csrf_token_hash: csrfHash,
    key_version: 1,
    user_id: userId,
    absolute_expires_at: new Date(Date.now() + 12 * 60 * 60 * 1000),
    idle_expires_at: new Date(Date.now() + 30 * 60 * 1000),
    access,
    refresh,
    inserts: 0,
    ...initial,
  }
  const calls = []

  return {
    state,
    calls,
    async query(sql, params) {
      const call = { sql, params }
      calls.push(call)

      if (sql.includes('insert into public.auth_attempt_counters')) {
        if (state.rateAllowed === false) {
          call.rowCount = 0
          return { rows: [] }
        }

        call.rowCount = 1
        return { rows: [{ count: 1, window_start: new Date() }] }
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
          call.rowCount = 0
          return { rows: [] }
        }

        state.refresh_state = 'pending'
        state.refresh_generation = params[1]
        state.refresh_started_at = state.forceStartedAt ?? new Date()
        state.refresh_token_hash = params[2]
        call.rowCount = 1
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
          call.rowCount = 0
          return { rowCount: 0 }
        }

        state.refresh_state = 'ready'
        state.refresh_generation = null
        state.refresh_started_at = null
        state.refresh_token_hash = null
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
        call.rowCount = 1
        return { rowCount: 1 }
      }

      if (sql.includes("refresh_state = 'unknown'")) {
        if (!state.present) {
          call.rowCount = 0
          return { rowCount: 0 }
        }

        if (sql.includes('refresh_generation = $2')) {
          if (
            state.refresh_state !== 'pending' ||
            state.refresh_generation !== params[1]
          ) {
            call.rowCount = 0
            return { rowCount: 0 }
          }
        } else if (state.refresh_state !== 'pending') {
          call.rowCount = 0
          return { rowCount: 0 }
        }

        state.refresh_state = 'unknown'
        state.refresh_generation = null
        state.refresh_started_at = null
        state.refresh_token_hash = null
        state.access = null
        state.refresh = null
        call.rowCount = 1
        return { rowCount: 1 }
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
        state.access = null
        state.refresh = null
        return { rows: [row] }
      }

      if (sql.includes('delete from public.account_sessions')) {
        if (!state.present || params[0] !== sessionHash) {
          return { rowCount: 0 }
        }

        state.present = false
        state.refresh_state = null
        return { rowCount: 1 }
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
        sql.includes('select') &&
        !sql.includes('delete')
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
              refresh_generation: state.refresh_generation,
              refresh_started_at: state.refresh_started_at,
              refresh_token_hash: state.refresh_token_hash,
              key_version: state.key_version,
              access_ciphertext: state.access?.ciphertext ?? null,
              access_nonce: state.access?.nonce ?? null,
              access_tag: state.access?.tag ?? null,
              refresh_ciphertext: state.refresh?.ciphertext ?? null,
              refresh_nonce: state.refresh?.nonce ?? null,
              refresh_tag: state.refresh?.tag ?? null,
              csrf_token_hash: state.csrf_token_hash,
              absolute_expires_at: state.absolute_expires_at,
              idle_expires_at: state.idle_expires_at,
              created_at: new Date(),
              updated_at: new Date(),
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

function logoutInput(store, overrides = {}) {
  return {
    database: store,
    sessionHash,
    csrfSecret,
    key,
    supabaseUrl: 'http://127.0.0.1:54321',
    anonKey: 'anon-key',
    ...overrides,
  }
}

function refreshInput(store, overrides = {}) {
  return {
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
    ...overrides,
  }
}

function isSaveRefreshSql(sql) {
  return (
    sql.includes("refresh_state = 'ready'") &&
    sql.includes('refresh_generation = null') &&
    sql.includes('access_ciphertext = $4')
  )
}

function isUnknownSql(sql) {
  return sql.includes("refresh_state = 'unknown'")
}

function saveAttempts(store) {
  return store.calls.filter((call) => isSaveRefreshSql(call.sql))
}

function unknownAttempts(store) {
  return store.calls.filter((call) => isUnknownSql(call.sql))
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) {
      return
    }

    await new Promise((resolve) => setImmediate(resolve))
  }

  throw new Error('condition was not met')
}

function internalRequest(body = { sessionHash, csrfSecret }) {
  return {
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      'x-mshop-client-ip': '203.0.113.10',
      'x-mshop-internal-secret': bffSecretText,
    },
    body,
  }
}

describe('logoutAccountSession', () => {
  it('deletes a ready session and revokes with the returned access token', async () => {
    const store = createStore()
    const revoked = []
    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async (input) => {
        revoked.push(input.accessToken)
        return { outcome: 'revoked' }
      },
    })

    assert.equal(result.status, 'logged_out')
    assert.equal(store.state.present, false)
    assert.deepEqual(revoked, [accessPlain])
    assert.equal(
      store.calls.some((call) => call.sql.includes('returning')),
      true,
    )
  })

  it('deletes a pending session and still attempts revoke', async () => {
    const store = createStore({
      refresh_state: 'pending',
      refresh_generation: randomUUID(),
      refresh_started_at: new Date(),
      refresh_token_hash: sha256Hex(oldRefresh),
    })
    let revokeCalls = 0
    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async () => {
        revokeCalls += 1
        return { outcome: 'revoked' }
      },
    })

    assert.equal(result.status, 'logged_out')
    assert.equal(store.state.present, false)
    assert.equal(revokeCalls, 1)
  })

  it('deletes an unknown session without revoke when tokens are cleared', async () => {
    const store = createStore({
      refresh_state: 'unknown',
      access: null,
      refresh: null,
    })
    let revokeCalls = 0
    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async () => {
        revokeCalls += 1
        return { outcome: 'revoked' }
      },
    })

    assert.equal(result.status, 'logged_out')
    assert.equal(store.state.present, false)
    assert.equal(revokeCalls, 0)
  })

  it('returns success when the session row is already gone', async () => {
    const store = createStore({ present: false })
    let revokeCalls = 0
    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async () => {
        revokeCalls += 1
        return { outcome: 'revoked' }
      },
    })

    assert.equal(result.status, 'logged_out')
    assert.equal(revokeCalls, 0)
  })

  it('rejects an invalid csrf secret without deleting or revoking', async () => {
    const store = createStore()
    let revokeCalls = 0
    const result = await logoutAccountSession(
      logoutInput(store, { csrfSecret: wrongCsrf }),
      {
        revokeSession: async () => {
          revokeCalls += 1
          return { outcome: 'revoked' }
        },
      },
    )

    assert.equal(result.status, 'invalid_csrf')
    assert.equal(store.state.present, true)
    assert.equal(store.state.refresh_state, 'ready')
    assert.equal(revokeCalls, 0)
  })

  it('deletes the session when decrypt fails and skips revoke', async () => {
    const store = createStore({
      access: {
        ciphertext: Buffer.from('not-valid-ciphertext'),
        nonce: randomBytes(12),
        tag: randomBytes(16),
        version: 1,
      },
    })
    let revokeCalls = 0
    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async () => {
        revokeCalls += 1
        return { outcome: 'revoked' }
      },
    })

    assert.equal(result.status, 'logged_out')
    assert.equal(store.state.present, false)
    assert.equal(revokeCalls, 0)
    assert.equal(JSON.stringify(result).includes(accessPlain), false)
  })

  it('keeps local logout success when revoke times out', async () => {
    const store = createStore()
    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async () => ({ outcome: 'unknown' }),
    })

    assert.equal(result.status, 'logged_out')
    assert.equal(store.state.present, false)
  })

  it('revokes the access token returned by DELETE after a refresh save', async () => {
    const firstAccess = sealed(accessPlain)
    const secondPlain = futureAccessToken(7200, { sub: userId })
    const secondAccess = sealed(secondPlain)
    const store = createStore({ access: firstAccess })
    const revoked = []

    store.state.access = secondAccess
    store.state.key_version = secondAccess.version

    const result = await logoutAccountSession(logoutInput(store), {
      revokeSession: async (input) => {
        revoked.push(input.accessToken)
        return { outcome: 'revoked' }
      },
    })

    assert.equal(result.status, 'logged_out')
    assert.deepEqual(revoked, [secondPlain])
    assert.equal(revoked.includes(accessPlain), false)
  })

  it('does not recreate a session when refresh finishes after logout', async () => {
    const lateAccess = futureAccessToken(3600, { sub: userId })
    const store = createStore({
      access: sealed(expiredAccessToken(120, { sub: userId })),
      refresh: sealed(oldRefresh),
    })
    let releaseAuth
    const authGate = new Promise((resolve) => {
      releaseAuth = resolve
    })
    const revoked = []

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
            accessToken: lateAccess,
            refreshToken: 'late-refresh-token',
            userId,
          }
        },
        revokeSession: async (input) => {
          revoked.push(input.accessToken)
          return { outcome: 'revoked' }
        },
      },
    )

    await waitFor(() => store.state.refresh_state === 'pending')
    const generation = store.state.refresh_generation

    const logoutResult = await logoutAccountSession(logoutInput(store), {
      revokeSession: async (input) => {
        revoked.push(`logout:${input.accessToken}`)
        return { outcome: 'revoked' }
      },
    })

    assert.equal(logoutResult.status, 'logged_out')
    assert.equal(store.state.present, false)

    releaseAuth()
    const refreshResult = await refreshPromise

    assert.equal(refreshResult.status, 'unknown')
    assert.equal(Object.hasOwn(refreshResult, 'accessToken'), false)
    assert.equal(Object.hasOwn(refreshResult, 'refreshToken'), false)
    assert.equal(store.state.inserts, 0)
    assert.equal(store.state.present, false)
    assert.deepEqual(
      saveAttempts(store).map((call) => call.rowCount),
      [0],
    )
    assert.equal(
      saveAttempts(store).some((call) => call.params[1] === generation),
      true,
    )
    assert.equal(unknownAttempts(store).length > 0, true)
    assert.equal(
      unknownAttempts(store).every(
        (call) =>
          call.params[0] === sessionHash &&
          call.params[1] === generation &&
          call.rowCount === 0,
      ),
      true,
    )
    assert.equal(
      revoked.some((token) => String(token).startsWith('logout:')),
      true,
    )
    assert.equal(revoked.includes(lateAccess), true)
    assert.equal(JSON.stringify(refreshResult).includes(lateAccess), false)
    assert.equal(
      JSON.stringify(refreshResult).includes('late-refresh-token'),
      false,
    )
  })
})

describe('logout × refresh race', () => {
  it('ages pending past fifteen seconds then logout still blocks a late save', async () => {
    const lateAccess = futureAccessToken(3600, { sub: userId })
    const store = createStore({
      access: sealed(expiredAccessToken(120, { sub: userId })),
      refresh: sealed(oldRefresh),
    })
    let releaseAuth
    const authGate = new Promise((resolve) => {
      releaseAuth = resolve
    })

    const refreshPromise = refreshAccountSession(refreshInput(store), {
      refreshAuth: async () => {
        await authGate
        return {
          accessToken: lateAccess,
          refreshToken: 'aged-late-refresh',
          userId,
        }
      },
      revokeSession: async () => ({ outcome: 'revoked' }),
    })

    await waitFor(() => store.state.refresh_state === 'pending')
    store.state.forceStartedAt = new Date(Date.now() - 20_000)
    store.state.refresh_started_at = store.state.forceStartedAt

    assert.equal(
      (await logoutAccountSession(logoutInput(store))).status,
      'logged_out',
    )
    assert.equal(store.state.present, false)

    releaseAuth()
    const refreshResult = await refreshPromise

    assert.equal(refreshResult.status, 'unknown')
    assert.equal(Object.hasOwn(refreshResult, 'accessToken'), false)
    assert.equal(store.state.present, false)
    assert.equal(store.state.inserts, 0)
    assert.equal(
      saveAttempts(store).every((call) => call.rowCount === 0),
      true,
    )
  })

  it('keeps the session deleted when logout runs after a successful refresh save', async () => {
    const store = createStore({
      access: sealed(expiredAccessToken(120, { sub: userId })),
      refresh: sealed(oldRefresh),
    })
    const refreshedAccess = futureAccessToken(3600, { sub: userId })
    const revoked = []

    const refreshResult = await refreshAccountSession(refreshInput(store), {
      refreshAuth: async () => ({
        accessToken: refreshedAccess,
        refreshToken: 'saved-refresh-token',
        userId,
      }),
      revokeSession: async () => {
        throw new Error('revoke should not run during successful refresh')
      },
    })

    assert.equal(refreshResult.status, 'ready')
    assert.equal(store.state.present, true)
    assert.equal(store.state.refresh_state, 'ready')
    assert.equal(store.state.inserts, 0)
    assert.equal(saveAttempts(store).at(-1)?.rowCount, 1)

    const logoutResult = await logoutAccountSession(logoutInput(store), {
      revokeSession: async (input) => {
        revoked.push(input.accessToken)
        return { outcome: 'revoked' }
      },
    })

    assert.equal(logoutResult.status, 'logged_out')
    assert.equal(store.state.present, false)
    assert.equal(store.state.inserts, 0)
    assert.deepEqual(revoked, [refreshedAccess])
    assert.equal(
      store.calls.some((call) =>
        call.sql.includes('insert into public.account_sessions'),
      ),
      false,
    )
  })
})

describe('handleLogoutAccountSession', () => {
  it('maps logged_out and invalid_csrf for a trusted internal call', async () => {
    const loggedOut = await handleLogoutAccountSession(internalRequest(), {
      database: { async query() {} },
      bffInternalSecret: bffSecret,
      bffTrustedPeers: ['127.0.0.1', '::1'],
      sessionTokenKey: key,
      logoutAccountSession: async () => ({ status: 'logged_out' }),
    })
    const invalid = await handleLogoutAccountSession(internalRequest(), {
      database: { async query() {} },
      bffInternalSecret: bffSecret,
      bffTrustedPeers: ['127.0.0.1', '::1'],
      sessionTokenKey: key,
      logoutAccountSession: async () => ({ status: 'invalid_csrf' }),
    })

    assert.equal(loggedOut.status, 200)
    assert.deepEqual(loggedOut.body, { code: 'logged_out' })
    assert.equal(invalid.status, 403)
    assert.deepEqual(invalid.body, { code: 'invalid_csrf' })
    assert.equal(JSON.stringify(loggedOut.body).includes(csrfSecret), false)
    assert.equal(JSON.stringify(loggedOut.body).includes(sessionHash), false)
  })

  it('rejects untrusted peers before logout and sets no-store on the route', async () => {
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
            sessionTokenKey: key,
            supabaseUrl: 'http://127.0.0.1:54321',
            supabaseAnonKey: 'anon-key',
            revokeSession: async () => ({ outcome: 'revoked' }),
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
        `http://127.0.0.1:${port}/api/v1/internal/account-sessions/logout`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mshop-client-ip': '203.0.113.10',
            'x-mshop-internal-secret': 'wrong-secret',
          },
          body: JSON.stringify({ sessionHash, csrfSecret }),
        },
      )
      const forbiddenBody = await forbidden.json()

      assert.equal(forbidden.status, 403)
      assert.deepEqual(forbiddenBody, { code: 'forbidden' })
      assert.equal(store.state.present, true)

      const ok = await fetch(
        `http://127.0.0.1:${port}/api/v1/internal/account-sessions/logout`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mshop-client-ip': '203.0.113.10',
            'x-mshop-internal-secret': bffSecretText,
          },
          body: JSON.stringify({ sessionHash, csrfSecret }),
        },
      )
      const okBody = await ok.json()

      assert.equal(ok.status, 200)
      assert.deepEqual(okBody, { code: 'logged_out' })
      assert.equal(ok.headers.get('cache-control'), 'no-store')
      assert.equal(store.state.present, false)
      assert.equal(JSON.stringify(okBody).includes(csrfSecret), false)
      assert.equal(JSON.stringify(okBody).includes(accessPlain), false)
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })
})
