import { timingSafeEqual } from 'node:crypto'
import {
  AccountSessionWriteError,
  findAccountSession,
  isLoginChallengeValue,
  sha256Hex,
} from './repository.js'

const SESSION_HASH = /^[0-9a-f]{64}$/
const CSRF_HASH = /^[0-9a-f]{64}$/
const USER_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class VerifyAccountSessionCsrfError extends Error {
  constructor(code) {
    super('Account session CSRF verification failed')
    this.name = 'VerifyAccountSessionCsrfError'
    this.code = code
  }
}

/**
 * Verifies session CSRF against id_hash without mutating the row.
 * Validity matches logout CSRF checks: row exists for sessionHash, plus userId bind.
 * Does not apply inspect idle/absolute/refresh_state policy.
 */
export async function verifyAccountSessionCsrf(
  { database, userId, sessionHash, csrfSecret } = {},
  dependencies = {},
) {
  if (typeof sessionHash !== 'string' || !SESSION_HASH.test(sessionHash)) {
    return { ok: false }
  }

  if (!isLoginChallengeValue(csrfSecret)) {
    return { ok: false }
  }

  if (typeof userId !== 'string' || !USER_ID.test(userId)) {
    return { ok: false }
  }

  if (!database || typeof database.query !== 'function') {
    throw new VerifyAccountSessionCsrfError('unavailable')
  }

  const findSession = dependencies.findSession ?? findAccountSession

  let row

  try {
    row = await findSession(database, sessionHash)
  } catch (error) {
    if (error instanceof AccountSessionWriteError) {
      throw new VerifyAccountSessionCsrfError(error.code)
    }

    throw new VerifyAccountSessionCsrfError('unavailable')
  }

  if (!row) {
    return { ok: false }
  }

  if (row.user_id !== userId) {
    return { ok: false }
  }

  if (!csrfHashMatches(csrfSecret, row.csrf_token_hash)) {
    return { ok: false }
  }

  return { ok: true }
}

function csrfHashMatches(csrfSecret, storedHash) {
  if (typeof storedHash !== 'string' || !CSRF_HASH.test(storedHash)) {
    return false
  }

  const presented = Buffer.from(sha256Hex(csrfSecret), 'utf8')
  const expected = Buffer.from(storedHash, 'utf8')

  return (
    presented.length === expected.length && timingSafeEqual(presented, expected)
  )
}
