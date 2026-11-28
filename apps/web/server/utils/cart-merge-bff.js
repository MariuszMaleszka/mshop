import { buildApiUrl } from '../../app/composables/use-api.js'
import { checkRequestSource } from '../../app/modules/request-source/check-request-source.js'
import { readCookieValue } from '../../app/modules/request-source/read-cookie.js'
import {
  isLoginChallengeValue,
  sha256Hex,
} from '../../../api/src/account-session/repository.js'
import {
  GUEST_SESSION_COOKIE,
  readGuestSessionId,
} from '../../../api/src/session/guest-session.js'
import { accountSessionCookieName } from './account-login.js'
import { readAccountSession } from './read-account-session.js'

const MERGE_TIMEOUT_MS = 8000
const ACCOUNT_SESSION_HASH_HEADER = 'x-mshop-account-session-hash'

export async function mergeGuestCart({
  origin,
  referer,
  cookieHeader,
  csrfToken,
  request,
  allowedOrigin,
  runtimeConfig,
  nodeEnv,
  fetchImpl = fetch,
  timeoutMs = MERGE_TIMEOUT_MS,
  readSession = readAccountSession,
} = {}) {
  const source = checkRequestSource({ origin, referer, allowedOrigin })

  if (!source.ok) {
    return source.reason === 'invalid_config'
      ? failure(503, 'unavailable')
      : failure(403, 'forbidden')
  }

  const accountCookie = readCookieValue(
    cookieHeader,
    accountSessionCookieName(nodeEnv),
  )

  if (accountCookie.status !== 'present') {
    return failure(401, 'unauthorized')
  }

  if (!isLoginChallengeValue(csrfToken)) {
    return failure(403, 'forbidden')
  }

  const session = await readSession({
    request,
    runtimeConfig,
    nodeEnv,
    fetchImpl,
    timeoutMs,
  })

  if (session.ok !== true) {
    return mapSessionFailure(session.code)
  }

  const sessionHash = sha256Hex(accountCookie.value)
  const guestSessionId = readGuestSessionId(cookieHeader)
  const url = buildApiUrl(runtimeConfig?.public?.apiBase, 'cart/merge')

  if (!url || typeof fetchImpl !== 'function') {
    return failure(503, 'unavailable')
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return failure(503, 'unavailable')
  }

  const headers = {
    authorization: `Bearer ${session.accessToken}`,
    'x-csrf-token': csrfToken,
    [ACCOUNT_SESSION_HASH_HEADER]: sessionHash,
  }

  if (guestSessionId) {
    headers.cookie = `${GUEST_SESSION_COOKIE}=${guestSessionId}`
  }

  let response

  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    return failure(503, 'unavailable')
  }

  if (response.status === 200) {
    return {
      status: 200,
      body: {
        code: guestSessionId ? 'processed' : 'skipped',
      },
    }
  }

  if (response.status === 401) {
    return failure(401, 'unauthorized')
  }

  if (response.status === 403) {
    return failure(403, 'forbidden')
  }

  if (response.status === 429) {
    return failure(429, 'rate_limited')
  }

  if (response.status === 503) {
    return failure(503, 'unavailable')
  }

  return failure(503, 'failed')
}

function mapSessionFailure(code) {
  if (code === 'invalid_session') {
    return failure(401, 'invalid_session')
  }

  if (code === 'rate_limited') {
    return failure(429, 'rate_limited')
  }

  if (code === 'session_pending') {
    return failure(503, 'session_pending')
  }

  return failure(503, 'unavailable')
}

function failure(status, code) {
  return {
    status,
    body: { code },
  }
}
