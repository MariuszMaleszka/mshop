import { z } from 'zod'
import {
  authenticateInternalRequest,
  internalCallHttpResult,
} from '../http/internal-call.js'
import { isLoginChallengeValue } from './repository.js'
import {
  LogoutAccountSessionError,
  logoutAccountSession,
} from './logout-account-session.js'

export const LOGOUT_ACCOUNT_SESSION_PATH =
  '/api/v1/internal/account-sessions/logout'

const logoutBodySchema = z
  .object({
    sessionHash: z.string().regex(/^[0-9a-f]{64}$/),
    csrfSecret: z.string().refine(isLoginChallengeValue),
  })
  .strict()

export async function handleLogoutAccountSession(request, dependencies = {}) {
  const auth = authenticateInternalRequest(request, {
    secret: dependencies.bffInternalSecret,
    trustedPeers: dependencies.bffTrustedPeers,
  })

  if (!auth.ok) {
    return internalCallHttpResult(auth)
  }

  const parsed = logoutBodySchema.safeParse(request?.body)

  if (!parsed.success) {
    return failure(400, 'invalid_request')
  }

  const logout = dependencies.logoutAccountSession ?? logoutAccountSession

  try {
    const result = await logout(
      {
        database: dependencies.database,
        sessionHash: parsed.data.sessionHash,
        csrfSecret: parsed.data.csrfSecret,
        key: dependencies.sessionTokenKey,
        supabaseUrl: dependencies.supabaseUrl,
        anonKey: dependencies.supabaseAnonKey,
      },
      {
        findSession: dependencies.findSession,
        deleteReturning: dependencies.deleteReturning,
        revokeSession: dependencies.revokeSession,
      },
    )

    if (result?.status === 'logged_out') {
      return { status: 200, body: { code: 'logged_out' } }
    }

    if (result?.status === 'invalid_csrf') {
      return failure(403, 'invalid_csrf')
    }

    return failure(500, 'internal_error')
  } catch (error) {
    if (
      error instanceof LogoutAccountSessionError &&
      error.code === 'unavailable'
    ) {
      return failure(503, 'unavailable')
    }

    if (
      error instanceof LogoutAccountSessionError &&
      error.code === 'rejected'
    ) {
      return failure(400, 'invalid_request')
    }

    return failure(500, 'internal_error')
  }
}

function failure(status, code) {
  return { status, body: { code } }
}
