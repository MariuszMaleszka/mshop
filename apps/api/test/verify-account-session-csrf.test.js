import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  AccountSessionWriteError,
  createLoginChallengeValue,
  sha256Hex,
} from '../src/account-session/repository.js'
import {
  VerifyAccountSessionCsrfError,
  verifyAccountSessionCsrf,
} from '../src/account-session/verify-account-session-csrf.js'

const sessionId = createLoginChallengeValue()
const sessionHash = sha256Hex(sessionId)
const csrfSecret = createLoginChallengeValue()
const csrfHash = sha256Hex(csrfSecret)
const wrongCsrf = createLoginChallengeValue()
const userId = randomUUID()
const otherUserId = randomUUID()

describe('verifyAccountSessionCsrf', () => {
  it('accepts a matching secret for the session owned by userId', async () => {
    const lookups = []
    const database = { query: async () => ({ rows: [] }) }
    const result = await verifyAccountSessionCsrf(
      {
        database,
        userId,
        sessionHash,
        csrfSecret,
      },
      {
        findSession: async (_database, idHash) => {
          lookups.push(idHash)
          return {
            id_hash: idHash,
            user_id: userId,
            csrf_token_hash: csrfHash,
            refresh_state: 'ready',
          }
        },
      },
    )

    assert.deepEqual(result, { ok: true })
    assert.deepEqual(lookups, [sessionHash])
  })

  it('rejects an invalid sessionHash format without querying', async () => {
    let called = false
    const result = await verifyAccountSessionCsrf(
      {
        database: {
          query: async () => {
            called = true
            return { rows: [] }
          },
        },
        userId,
        sessionHash: 'not-a-hash',
        csrfSecret,
      },
      {
        findSession: async () => {
          called = true
          return null
        },
      },
    )

    assert.deepEqual(result, { ok: false })
    assert.equal(called, false)
  })

  it('rejects an invalid csrfSecret format without querying', async () => {
    let called = false
    const result = await verifyAccountSessionCsrf(
      {
        database: { query: async () => ({ rows: [] }) },
        userId,
        sessionHash,
        csrfSecret: 'short',
      },
      {
        findSession: async () => {
          called = true
          return null
        },
      },
    )

    assert.deepEqual(result, { ok: false })
    assert.equal(called, false)
  })

  it('rejects a missing session with the same negative result', async () => {
    const result = await verifyAccountSessionCsrf(
      {
        database: { query: async () => ({ rows: [] }) },
        userId,
        sessionHash,
        csrfSecret,
      },
      {
        findSession: async () => null,
      },
    )

    assert.deepEqual(result, { ok: false })
  })

  it('rejects a session owned by another user without distinguishing the cause', async () => {
    const result = await verifyAccountSessionCsrf(
      {
        database: { query: async () => ({ rows: [] }) },
        userId,
        sessionHash,
        csrfSecret,
      },
      {
        findSession: async () => ({
          id_hash: sessionHash,
          user_id: otherUserId,
          csrf_token_hash: csrfHash,
        }),
      },
    )

    assert.deepEqual(result, { ok: false })
  })

  it('rejects a wrong CSRF secret with the same negative result', async () => {
    const result = await verifyAccountSessionCsrf(
      {
        database: { query: async () => ({ rows: [] }) },
        userId,
        sessionHash,
        csrfSecret: wrongCsrf,
      },
      {
        findSession: async () => ({
          id_hash: sessionHash,
          user_id: userId,
          csrf_token_hash: csrfHash,
        }),
      },
    )

    assert.deepEqual(result, { ok: false })
  })

  it('rejects a missing or malformed csrf_token_hash', async () => {
    for (const csrf_token_hash of [undefined, null, '', 'abc', 12]) {
      const result = await verifyAccountSessionCsrf(
        {
          database: { query: async () => ({ rows: [] }) },
          userId,
          sessionHash,
          csrfSecret,
        },
        {
          findSession: async () => ({
            id_hash: sessionHash,
            user_id: userId,
            csrf_token_hash,
          }),
        },
      )

      assert.deepEqual(result, { ok: false })
    }
  })

  it('propagates repository unavailable failures', async () => {
    await assert.rejects(
      () =>
        verifyAccountSessionCsrf(
          {
            database: { query: async () => ({ rows: [] }) },
            userId,
            sessionHash,
            csrfSecret,
          },
          {
            findSession: async () => {
              throw new AccountSessionWriteError('unavailable')
            },
          },
        ),
      (error) =>
        error instanceof VerifyAccountSessionCsrfError &&
        error.code === 'unavailable',
    )
  })

  it('looks up only by id_hash and never updates or rotates CSRF', async () => {
    const sqlCalls = []
    const database = {
      async query(sql, params) {
        sqlCalls.push({ sql, params })
        return {
          rows: [
            {
              id_hash: sessionHash,
              user_id: userId,
              csrf_token_hash: csrfHash,
            },
          ],
        }
      },
    }

    const result = await verifyAccountSessionCsrf({
      database,
      userId,
      sessionHash,
      csrfSecret,
    })

    assert.deepEqual(result, { ok: true })
    assert.equal(sqlCalls.length, 1)
    assert.match(sqlCalls[0].sql, /where id_hash = \$1/i)
    assert.equal(sqlCalls[0].sql.includes('user_id = $'), false)
    assert.match(sqlCalls[0].sql, /select/i)
    assert.equal(/\bupdate\b/i.test(sqlCalls[0].sql), false)
    assert.equal(/\binsert\b/i.test(sqlCalls[0].sql), false)
    assert.equal(/\bdelete\b/i.test(sqlCalls[0].sql), false)
    assert.deepEqual(sqlCalls[0].params, [sessionHash])
  })

  it('does not match a session by user_id alone', async () => {
    const lookups = []
    const result = await verifyAccountSessionCsrf(
      {
        database: { query: async () => ({ rows: [] }) },
        userId,
        sessionHash,
        csrfSecret,
      },
      {
        findSession: async (_database, idHash) => {
          lookups.push(idHash)
          return {
            id_hash: idHash,
            user_id: userId,
            csrf_token_hash: sha256Hex(wrongCsrf),
          }
        },
      },
    )

    assert.deepEqual(lookups, [sessionHash])
    assert.deepEqual(result, { ok: false })
  })
})
