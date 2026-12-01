import { buildApiUrl } from '../../app/composables/use-api.js'
import { checkRequestSource } from '../../app/modules/request-source/check-request-source.js'
import { readCookieValue } from '../../app/modules/request-source/read-cookie.js'
import {
  isLoginChallengeValue,
  sha256Hex,
} from '../../../api/src/account-session/repository.js'
import { accountSessionCookieName } from './account-login.js'
import { verifyCheckoutBinding } from './checkout-binding.js'
import { readAccountSession } from './read-account-session.js'

const CHECKOUT_TIMEOUT_MS = 8000
const ACCOUNT_SESSION_HASH_HEADER = 'x-mshop-account-session-hash'
const CONTEXT_CHANGED_MESSAGE =
  'Checkout session context changed. Refresh checkout and try again.'
const ERROR_CODE = /^[A-Z0-9_]{1,64}$/

const UPSTREAM_CODES = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
}

/**
 * Account checkout via Express. Browser never receives Bearer or session hash;
 * guest cookie is never forwarded and guest checkout is never used.
 */
export async function placeAccountCheckout({
  origin,
  referer,
  cookieHeader,
  csrfToken,
  checkoutBinding,
  idempotencyKey,
  request,
  allowedOrigin,
  runtimeConfig,
  nodeEnv,
  body,
  fetchImpl = fetch,
  timeoutMs = CHECKOUT_TIMEOUT_MS,
  readSession = readAccountSession,
} = {}) {
  try {
    const source = checkRequestSource({ origin, referer, allowedOrigin })

    if (!source.ok) {
      return source.reason === 'invalid_config'
        ? unavailable()
        : failure(403, 'forbidden')
    }

    const accountCookie = readCookieValue(
      cookieHeader,
      accountSessionCookieName(nodeEnv),
    )

    if (accountCookie.status === 'absent') {
      return failure(401, 'no_account_session')
    }

    if (accountCookie.status !== 'present') {
      return failure(401, 'invalid_session')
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
    const binding = verifyCheckoutBinding({
      presented: checkoutBinding,
      sessionHash,
      bffInternalSecret: runtimeConfig?.bffInternalSecret,
    })

    if (!binding.ok) {
      return binding.reason === 'unavailable' ? unavailable() : contextChanged()
    }

    const secrets = [
      session.accessToken,
      session.refreshToken,
      csrfToken,
      accountCookie.value,
      sessionHash,
      typeof checkoutBinding === 'string' ? checkoutBinding : '',
      typeof cookieHeader === 'string' ? cookieHeader : '',
      runtimeSecret(runtimeConfig),
    ].filter((value) => typeof value === 'string' && value.length > 0)

    return await callUpstreamCheckout({
      body,
      idempotencyKey,
      accessToken: session.accessToken,
      csrfToken,
      sessionHash,
      secrets,
      apiBase: runtimeConfig?.public?.apiBase,
      fetchImpl,
      timeoutMs,
    })
  } catch {
    return unavailable()
  }
}

async function callUpstreamCheckout({
  body,
  idempotencyKey,
  accessToken,
  csrfToken,
  sessionHash,
  secrets,
  apiBase,
  fetchImpl,
  timeoutMs,
}) {
  const url = buildApiUrl(apiBase, 'checkout')

  if (!url || typeof fetchImpl !== 'function') {
    return unavailable()
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return unavailable()
  }

  const headers = {
    authorization: `Bearer ${accessToken}`,
    'x-csrf-token': csrfToken,
    [ACCOUNT_SESSION_HASH_HEADER]: sessionHash,
    'content-type': 'application/json',
  }

  if (typeof idempotencyKey === 'string') {
    headers['idempotency-key'] = idempotencyKey
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  let response

  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body ?? null),
      signal: controller.signal,
    })
  } catch {
    return unavailable()
  } finally {
    clearTimeout(timer)
  }

  let responseBody

  try {
    responseBody = await response.json()
  } catch {
    return unavailable()
  }

  if (containsSensitive(responseBody, secrets)) {
    return unavailable()
  }

  if (response.status === 201) {
    return successBody(responseBody)
  }

  return mapUpstreamError(response.status, responseBody)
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

  return unavailable()
}

function mapUpstreamError(status, body) {
  if (status === 409) {
    return conflictBody(body)
  }

  const expected = UPSTREAM_CODES[status]

  if (!expected || !isErrorEnvelope(body, expected)) {
    return unavailable()
  }

  if (status === 400 || status === 404) {
    return {
      status,
      body: {
        error: {
          code: body.error.code,
          message: body.error.message,
          details: sanitizeDetails(body.error.details),
        },
      },
    }
  }

  if (status === 401) {
    return failure(401, 'unauthorized')
  }

  if (status === 403) {
    return failure(403, 'forbidden')
  }

  if (status === 429) {
    return failure(429, 'rate_limited')
  }

  return unavailable()
}

function conflictBody(body) {
  if (!isConflictEnvelope(body)) {
    return unavailable()
  }

  return {
    status: 409,
    body: {
      error: {
        code: body.error.code,
        message: body.error.message,
        details: sanitizeDetails(body.error.details),
      },
    },
  }
}

function successBody(body) {
  if (
    !isPlainObject(body) ||
    Object.keys(body).length !== 2 ||
    !Object.hasOwn(body, 'data') ||
    !Object.hasOwn(body, 'meta') ||
    !isPlainObject(body.data) ||
    !isPlainObject(body.meta)
  ) {
    return unavailable()
  }

  return {
    status: 201,
    body: { data: body.data, meta: body.meta },
  }
}

function unavailable() {
  return failure(503, 'unavailable')
}

function contextChanged() {
  return {
    status: 409,
    body: {
      error: {
        code: 'CHECKOUT_CONTEXT_CHANGED',
        message: CONTEXT_CHANGED_MESSAGE,
        details: [],
      },
    },
  }
}

function failure(status, code) {
  return {
    status,
    body: { code },
  }
}

function sanitizeDetails(details) {
  if (!Array.isArray(details)) {
    return []
  }

  return details.filter(isSafeDetail).map((detail) => ({
    location: detail.location,
    path: detail.path,
    code: detail.code,
    message: detail.message,
  }))
}

function isSafeDetail(detail) {
  return (
    isPlainObject(detail) &&
    typeof detail.location === 'string' &&
    detail.location.length > 0 &&
    detail.location.length <= 32 &&
    typeof detail.path === 'string' &&
    detail.path.length <= 200 &&
    typeof detail.code === 'string' &&
    detail.code.length > 0 &&
    detail.code.length <= 64 &&
    safeMessage(detail.message)
  )
}

function isConflictEnvelope(body) {
  return (
    isPlainObject(body) &&
    Object.keys(body).length === 1 &&
    isPlainObject(body.error) &&
    Object.keys(body.error).length === 3 &&
    typeof body.error.code === 'string' &&
    ERROR_CODE.test(body.error.code) &&
    safeMessage(body.error.message) &&
    Array.isArray(body.error.details)
  )
}

function isErrorEnvelope(body, code) {
  return (
    isPlainObject(body) &&
    Object.keys(body).length === 1 &&
    isPlainObject(body.error) &&
    Object.keys(body.error).length === 3 &&
    body.error.code === code &&
    safeMessage(body.error.message) &&
    Array.isArray(body.error.details)
  )
}

function safeMessage(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 300 &&
    !/[\r\n]/.test(value)
  )
}

function containsSensitive(value, secrets) {
  const visible = JSON.stringify(value)
  return secrets.some((secret) => visible.includes(secret))
}

function runtimeSecret(runtimeConfig) {
  const value = runtimeConfig?.bffInternalSecret
  return typeof value === 'string' ? value : ''
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
