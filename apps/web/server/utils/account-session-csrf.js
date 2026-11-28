import { buildApiUrl } from '../../app/composables/use-api.js'
import { checkRequestSource } from '../../app/modules/request-source/check-request-source.js'
import { readCookieValue } from '../../app/modules/request-source/read-cookie.js'
import {
  isLoginChallengeValue,
  sha256Hex,
} from '../../../api/src/account-session/repository.js'
import { accountSessionCookieName } from './account-login.js'
import { prepareInternalCallFromRequest } from './internal-call.js'

const ROTATE_TIMEOUT_MS = 8000

export async function bootstrapAccountSessionCsrf({
  origin,
  referer,
  cookieHeader,
  request,
  allowedOrigin,
  secret,
  apiBase,
  nodeEnv,
  fetchImpl = fetch,
  timeoutMs = ROTATE_TIMEOUT_MS,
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
    return failure(401, 'unauthorized')
  }

  if (session.status !== 'present') {
    return failure(401, 'unauthorized')
  }

  const internal = prepareInternalCallFromRequest(request, { secret })

  if (!internal.ok) {
    return failure(503, 'unavailable')
  }

  const url = buildApiUrl(apiBase, 'internal/account-sessions/csrf/rotate')

  if (!url) {
    return failure(503, 'unavailable')
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return failure(503, 'unavailable')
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
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    return failure(503, 'unavailable')
  }

  if (response.status === 200) {
    return successFromExpress(response)
  }

  if (response.status === 401) {
    return failure(401, 'invalid_session')
  }

  if (response.status === 429) {
    return failure(429, 'rate_limited')
  }

  if (response.status === 503) {
    return failure(503, await readServiceCode(response))
  }

  return failure(503, 'unavailable')
}

async function successFromExpress(response) {
  let body

  try {
    body = await response.json()
  } catch {
    return failure(503, 'unavailable')
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return failure(503, 'unavailable')
  }

  const keys = Object.keys(body)

  if (keys.length !== 1 || !keys.includes('csrfSecret')) {
    return failure(503, 'unavailable')
  }

  if (!isLoginChallengeValue(body.csrfSecret)) {
    return failure(503, 'unavailable')
  }

  return {
    status: 200,
    body: { csrfSecret: body.csrfSecret },
  }
}

async function readServiceCode(response) {
  try {
    const body = await response.json()
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      Object.keys(body).length === 1 &&
      body.code === 'session_pending'
    ) {
      return 'session_pending'
    }
  } catch {
    // Controlled public code only.
  }

  return 'unavailable'
}

function failure(status, code) {
  return {
    status,
    body: { code },
  }
}
