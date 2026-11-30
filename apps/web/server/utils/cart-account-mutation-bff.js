import { buildApiUrl } from '../../app/composables/use-api.js'
import { checkRequestSource } from '../../app/modules/request-source/check-request-source.js'
import { readCookieValue } from '../../app/modules/request-source/read-cookie.js'
import {
  isLoginChallengeValue,
  sha256Hex,
} from '../../../api/src/account-session/repository.js'
import { accountSessionCookieName } from './account-login.js'
import { readAccountSession } from './read-account-session.js'

const MUTATION_TIMEOUT_MS = 8000
const ACCOUNT_SESSION_HASH_HEADER = 'x-mshop-account-session-hash'
const METHODS = new Set(['POST', 'PATCH', 'DELETE'])

// Same acceptance rule as Express z.uuid() for cart item routes.
const UUID =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/

const UPSTREAM_CODES = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
}

/**
 * Account cart item mutations via Express. Browser never receives Bearer
 * or account session hash; guest cookie is never forwarded.
 */
export async function mutateAccountCart({
  method,
  origin,
  referer,
  cookieHeader,
  csrfToken,
  request,
  allowedOrigin,
  runtimeConfig,
  nodeEnv,
  body,
  itemId,
  fetchImpl = fetch,
  timeoutMs = MUTATION_TIMEOUT_MS,
  readSession = readAccountSession,
} = {}) {
  try {
    if (!METHODS.has(method)) {
      return failure(400, 'invalid_request')
    }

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

    const validated = validateMutationInput({ method, body, itemId })

    if (!validated.ok) {
      return validationFailure(validated.details)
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
    const secrets = [
      session.accessToken,
      session.refreshToken,
      csrfToken,
      accountCookie.value,
      sessionHash,
      typeof cookieHeader === 'string' ? cookieHeader : '',
      runtimeSecret(runtimeConfig),
    ].filter((value) => typeof value === 'string' && value.length > 0)

    return await callUpstreamMutation({
      method,
      path: validated.path,
      payload: validated.payload,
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

async function callUpstreamMutation({
  method,
  path,
  payload,
  accessToken,
  csrfToken,
  sessionHash,
  secrets,
  apiBase,
  fetchImpl,
  timeoutMs,
}) {
  const url = buildApiUrl(apiBase, path)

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
  }

  const init = {
    method,
    headers,
  }

  if (payload !== undefined) {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(payload)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  let response

  try {
    response = await fetchImpl(url, {
      ...init,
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

  if (response.status === 200) {
    return successBody(responseBody)
  }

  return mapUpstreamError(response.status, responseBody)
}

function validateMutationInput({ method, body, itemId }) {
  if (method === 'POST') {
    const productId = body?.productId
    const quantity = body?.quantity

    if (!UUID.test(String(productId ?? '')) || !isValidQuantity(quantity)) {
      return {
        ok: false,
        details: invalidBodyDetails(productId, quantity),
      }
    }

    return {
      ok: true,
      path: 'cart/items',
      payload: { productId, quantity },
    }
  }

  if (!UUID.test(String(itemId ?? ''))) {
    return {
      ok: false,
      details: [
        {
          location: 'params',
          path: 'id',
          code: 'invalid_string',
          message: 'Invalid UUID',
        },
      ],
    }
  }

  if (method === 'DELETE') {
    return {
      ok: true,
      path: `cart/items/${itemId}`,
      payload: undefined,
    }
  }

  const quantity = body?.quantity

  if (!isValidQuantity(quantity)) {
    return {
      ok: false,
      details: [
        {
          location: 'body',
          path: 'quantity',
          code: 'custom',
          message: 'Invalid request data',
        },
      ],
    }
  }

  return {
    ok: true,
    path: `cart/items/${itemId}`,
    payload: { quantity },
  }
}

function invalidBodyDetails(productId, quantity) {
  const details = []

  if (!UUID.test(String(productId ?? ''))) {
    details.push({
      location: 'body',
      path: 'productId',
      code: 'invalid_string',
      message: 'Invalid UUID',
    })
  }

  if (!isValidQuantity(quantity)) {
    details.push({
      location: 'body',
      path: 'quantity',
      code: 'custom',
      message: 'Invalid request data',
    })
  }

  return details
}

function isValidQuantity(value) {
  return Number.isInteger(value) && value > 0 && value <= 2147483647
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

function successBody(body) {
  if (
    !isPlainObject(body) ||
    Object.keys(body).length !== 2 ||
    !Object.hasOwn(body, 'data') ||
    !Object.hasOwn(body, 'meta') ||
    !isPlainObject(body.data) ||
    !Array.isArray(body.data.items) ||
    !isPlainObject(body.meta)
  ) {
    return unavailable()
  }

  return {
    status: 200,
    body: { data: body.data, meta: body.meta },
  }
}

function validationFailure(details = []) {
  return {
    status: 400,
    body: {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request data',
        details: sanitizeDetails(details),
      },
    },
  }
}

function unavailable() {
  return failure(503, 'unavailable')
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
