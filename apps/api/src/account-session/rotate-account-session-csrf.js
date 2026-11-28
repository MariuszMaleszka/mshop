import {
  AuthRateLimitError,
  consumeSessionCsrfRateLimit,
} from './rate-limit.js'
import {
  AccountSessionWriteError,
  createLoginChallengeValue,
  findAccountSessionClock,
  rotateAccountSessionCsrfHash,
  sha256Hex,
} from './repository.js'

const SESSION_HASH = /^[0-9a-f]{64}$/

export class RotateAccountSessionCsrfError extends Error {
  constructor(code) {
    super('Account session CSRF rotation failed')
    this.name = 'RotateAccountSessionCsrfError'
    this.code = code
  }
}

export async function rotateAccountSessionCsrf(
  { database, sessionHash, rateLimitKey, random } = {},
  dependencies = {},
) {
  if (typeof sessionHash !== 'string' || !SESSION_HASH.test(sessionHash)) {
    throw new RotateAccountSessionCsrfError('rejected')
  }

  if (!database || typeof database.query !== 'function') {
    throw new RotateAccountSessionCsrfError('unavailable')
  }

  const consumeLimit =
    dependencies.consumeSessionCsrfLimit ?? consumeSessionCsrfRateLimit
  const createSecret =
    dependencies.createSecret ?? createLoginChallengeValue
  const rotateHash =
    dependencies.rotateHash ?? rotateAccountSessionCsrfHash
  const findClock = dependencies.findClock ?? findAccountSessionClock

  let limit

  try {
    limit = await consumeLimit(database, {
      key: rateLimitKey,
      sessionId: sessionHash,
    })
  } catch (error) {
    if (error instanceof AuthRateLimitError) {
      throw new RotateAccountSessionCsrfError('unavailable')
    }

    throw new RotateAccountSessionCsrfError('unavailable')
  }

  if (limit?.allowed !== true) {
    return { status: 'rate_limited' }
  }

  let csrfSecret

  try {
    csrfSecret = createSecret(random)
  } catch {
    throw new RotateAccountSessionCsrfError('unavailable')
  }

  if (typeof csrfSecret !== 'string' || csrfSecret.length === 0) {
    throw new RotateAccountSessionCsrfError('unavailable')
  }

  const csrfTokenHash = sha256Hex(csrfSecret)
  let changed

  try {
    changed = await rotateHash(database, {
      idHash: sessionHash,
      csrfTokenHash,
    })
  } catch (error) {
    if (
      error instanceof AccountSessionWriteError &&
      error.code === 'rejected'
    ) {
      throw new RotateAccountSessionCsrfError('rejected')
    }

    throw new RotateAccountSessionCsrfError('unavailable')
  }

  if (changed === 1) {
    return { status: 'ready', csrfSecret }
  }

  return classifyFailedRotation(database, sessionHash, findClock)
}

async function classifyFailedRotation(database, sessionHash, findClock) {
  let row

  try {
    row = await findClock(database, sessionHash)
  } catch {
    throw new RotateAccountSessionCsrfError('unavailable')
  }

  if (!row) {
    return { status: 'not_found' }
  }

  if (row.refresh_state === 'pending') {
    if (row.pending_fresh === true) {
      return { status: 'pending' }
    }

    return { status: 'stale_pending' }
  }

  if (row.refresh_state === 'unknown') {
    return { status: 'unknown' }
  }

  if (row.absolute_valid !== true || row.idle_valid !== true) {
    return { status: 'expired' }
  }

  return { status: 'invalid' }
}
