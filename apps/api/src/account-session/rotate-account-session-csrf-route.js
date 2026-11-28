import { z } from 'zod'
import {
  authenticateInternalRequest,
  internalCallHttpResult,
} from '../http/internal-call.js'
import {
  RotateAccountSessionCsrfError,
  rotateAccountSessionCsrf,
} from './rotate-account-session-csrf.js'
import { isLoginChallengeValue } from './repository.js'

export const ROTATE_ACCOUNT_SESSION_CSRF_PATH =
  '/api/v1/internal/account-sessions/csrf/rotate'

const rotateBodySchema = z
  .object({
    sessionHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()

const INVALID_SESSION = new Set([
  'not_found',
  'expired',
  'stale_pending',
  'unknown',
  'invalid',
])

export async function handleRotateAccountSessionCsrf(
  request,
  dependencies = {},
) {
  const auth = authenticateInternalRequest(request, {
    secret: dependencies.bffInternalSecret,
    trustedPeers: dependencies.bffTrustedPeers,
  })

  if (!auth.ok) {
    return internalCallHttpResult(auth)
  }

  const parsed = rotateBodySchema.safeParse(request?.body)

  if (!parsed.success) {
    return failure(400, 'invalid_request')
  }

  const rotate =
    dependencies.rotateAccountSessionCsrf ?? rotateAccountSessionCsrf

  try {
    const result = await rotate({
      database: dependencies.database,
      sessionHash: parsed.data.sessionHash,
      rateLimitKey: dependencies.rateLimitHmacKey,
    })

    if (result?.status === 'ready') {
      return readyResponse(result)
    }

    if (result?.status === 'pending') {
      return failure(503, 'session_pending')
    }

    if (result?.status === 'rate_limited') {
      return failure(429, 'rate_limited')
    }

    if (INVALID_SESSION.has(result?.status)) {
      return failure(401, 'invalid_session')
    }

    return failure(500, 'internal_error')
  } catch (error) {
    if (
      error instanceof RotateAccountSessionCsrfError &&
      error.code === 'unavailable'
    ) {
      return failure(503, 'unavailable')
    }

    if (
      error instanceof RotateAccountSessionCsrfError &&
      error.code === 'rejected'
    ) {
      return failure(400, 'invalid_request')
    }

    return failure(500, 'internal_error')
  }
}

function readyResponse(result) {
  if (!isLoginChallengeValue(result.csrfSecret)) {
    return failure(500, 'internal_error')
  }

  return {
    status: 200,
    body: { csrfSecret: result.csrfSecret },
  }
}

function failure(status, code) {
  return { status, body: { code } }
}
