import { buildApiUrl } from '../../app/composables/use-api.js'
import { checkRequestSource } from '../../app/modules/request-source/check-request-source.js'
import { readCookieValue } from '../../app/modules/request-source/read-cookie.js'
import {
  isLoginChallengeValue,
  sha256Hex,
} from '../../../api/src/account-session/repository.js'
import {
  accountSessionCookieName,
  clearAccountSessionCookie,
} from './account-login.js'
import { prepareInternalCallFromRequest } from './internal-call.js'

const LOGOUT_TIMEOUT_MS = 8000

export async function logoutAccount({
  origin,
  referer,
  cookieHeader,
  csrfToken,
  request,
  allowedOrigin,
  secret,
  apiBase,
  nodeEnv,
  fetchImpl = fetch,
  timeoutMs = LOGOUT_TIMEOUT_MS,
}) {
  const source = checkRequestSource({ origin, referer, allowedOrigin })

  if (!source.ok) {
    return source.reason === 'invalid_config'
      ? failure(503, 'unavailable')
      : failure(403, 'forbidden')
  }

  const session = readCookieValue(
    cookieHeader,
    accountSessionCookieName(nodeEnv),
  )

  if (session.status === 'absent') {
    return successWithoutClear()
  }

  if (session.status !== 'present') {
    return failure(403, 'forbidden')
  }

  if (!isLoginChallengeValue(csrfToken)) {
    return failure(403, 'forbidden')
  }

  const internal = prepareInternalCallFromRequest(request, { secret })

  if (!internal.ok) {
    return clearedFailure(503, 'unavailable', nodeEnv)
  }

  const url = buildApiUrl(apiBase, 'internal/account-sessions/logout')

  if (!url) {
    return clearedFailure(503, 'unavailable', nodeEnv)
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return clearedFailure(503, 'unavailable', nodeEnv)
  }

  let response

  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        ...internal.headers,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sessionHash: sha256Hex(session.value),
        csrfSecret: csrfToken,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    return clearedFailure(503, 'unavailable', nodeEnv)
  }

  if (response.status === 403) {
    return failure(403, 'forbidden')
  }

  if (response.status === 200) {
    return clearedSuccess(nodeEnv)
  }

  return clearedFailure(503, 'unavailable', nodeEnv)
}

function successWithoutClear() {
  return {
    status: 200,
    body: { code: 'logged_out' },
    clearSession: false,
    sessionCookie: null,
  }
}

function clearedSuccess(nodeEnv) {
  return {
    status: 200,
    body: { code: 'logged_out' },
    clearSession: true,
    sessionCookie: clearAccountSessionCookie(nodeEnv),
  }
}

function clearedFailure(status, code, nodeEnv) {
  return {
    status,
    body: { code },
    clearSession: true,
    sessionCookie: clearAccountSessionCookie(nodeEnv),
  }
}

function failure(status, code) {
  return {
    status,
    body: { code },
    clearSession: false,
    sessionCookie: null,
  }
}
