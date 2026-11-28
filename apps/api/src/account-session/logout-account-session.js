import { timingSafeEqual } from 'node:crypto'
import { revokeSupabaseSession } from '../auth/supabase-logout.js'
import { decryptToken, TokenCipherError } from './token-cipher.js'
import {
  AccountSessionWriteError,
  deleteAccountSessionReturning,
  findAccountSession,
  isLoginChallengeValue,
  sha256Hex,
} from './repository.js'

const SESSION_HASH = /^[0-9a-f]{64}$/
const CSRF_HASH = /^[0-9a-f]{64}$/
const TOKEN_NONCE_BYTES = 12
const TOKEN_TAG_BYTES = 16

export class LogoutAccountSessionError extends Error {
  constructor(code) {
    super('Account session logout failed')
    this.name = 'LogoutAccountSessionError'
    this.code = code
  }
}

export async function logoutAccountSession(
  {
    database,
    sessionHash,
    csrfSecret,
    key,
    supabaseUrl,
    anonKey,
  } = {},
  dependencies = {},
) {
  if (typeof sessionHash !== 'string' || !SESSION_HASH.test(sessionHash)) {
    throw new LogoutAccountSessionError('rejected')
  }

  if (!isLoginChallengeValue(csrfSecret)) {
    throw new LogoutAccountSessionError('rejected')
  }

  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new LogoutAccountSessionError('rejected')
  }

  if (!database || typeof database.query !== 'function') {
    throw new LogoutAccountSessionError('unavailable')
  }

  const findSession = dependencies.findSession ?? findAccountSession
  const deleteReturning =
    dependencies.deleteReturning ?? deleteAccountSessionReturning
  const revokeSession = dependencies.revokeSession ?? revokeSupabaseSession

  let row

  try {
    row = await findSession(database, sessionHash)
  } catch (error) {
    if (error instanceof AccountSessionWriteError) {
      throw new LogoutAccountSessionError(error.code)
    }

    throw new LogoutAccountSessionError('unavailable')
  }

  if (!row) {
    return { status: 'logged_out' }
  }

  if (!csrfHashMatches(csrfSecret, row.csrf_token_hash)) {
    return { status: 'invalid_csrf' }
  }

  let deleted

  try {
    deleted = await deleteReturning(database, sessionHash)
  } catch (error) {
    if (
      error instanceof AccountSessionWriteError &&
      error.code === 'rejected'
    ) {
      throw new LogoutAccountSessionError('rejected')
    }

    throw new LogoutAccountSessionError('unavailable')
  }

  if (!deleted) {
    return { status: 'logged_out' }
  }

  const accessToken = readAccessToken(deleted, key)

  if (accessToken) {
    await revokeWithRetry(revokeSession, {
      supabaseUrl,
      anonKey,
      accessToken,
    })
  }

  return { status: 'logged_out' }
}

function csrfHashMatches(csrfSecret, storedHash) {
  if (typeof storedHash !== 'string' || !CSRF_HASH.test(storedHash)) {
    return false
  }

  const presented = Buffer.from(sha256Hex(csrfSecret), 'utf8')
  const expected = Buffer.from(storedHash, 'utf8')

  return (
    presented.length === expected.length &&
    timingSafeEqual(presented, expected)
  )
}

function readAccessToken(row, key) {
  if (
    !Buffer.isBuffer(row.access_ciphertext) ||
    row.access_ciphertext.length === 0 ||
    !Buffer.isBuffer(row.access_nonce) ||
    row.access_nonce.length !== TOKEN_NONCE_BYTES ||
    !Buffer.isBuffer(row.access_tag) ||
    row.access_tag.length !== TOKEN_TAG_BYTES ||
    !Number.isInteger(row.key_version)
  ) {
    return null
  }

  try {
    const plaintext = decryptToken(
      {
        ciphertext: row.access_ciphertext,
        nonce: row.access_nonce,
        tag: row.access_tag,
        version: row.key_version,
      },
      key,
    )

    return typeof plaintext === 'string' && plaintext.length > 0
      ? plaintext
      : null
  } catch (error) {
    if (error instanceof TokenCipherError) {
      return null
    }

    return null
  }
}

async function revokeWithRetry(revokeSession, input) {
  const first = await readRevocation(revokeSession, input)

  if (first !== 'unknown') {
    return
  }

  await readRevocation(revokeSession, input)
}

async function readRevocation(revokeSession, input) {
  try {
    const result = await revokeSession(input)

    if (
      result?.outcome === 'revoked' ||
      result?.outcome === 'rejected' ||
      result?.outcome === 'unknown'
    ) {
      return result.outcome
    }
  } catch {
    return 'unknown'
  }

  return 'unknown'
}
