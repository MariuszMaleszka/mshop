import { buildApiUrl } from '../../app/composables/use-api.js'
import { readCookieValue } from '../../app/modules/request-source/read-cookie.js'
import { sha256Hex } from '../../../api/src/account-session/repository.js'
import { accountSessionCookieName } from './account-login.js'
import { createCheckoutBinding } from './checkout-binding.js'
import { readAccountSession } from './read-account-session.js'

const CART_TIMEOUT_MS = 8000

const UPSTREAM_CODES = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
}

/**
 * Account cart GET. Distinguishes cookie absence (guest-eligible) from
 * present-but-invalid session without changing readAccountSession.
 */
export async function loadAccountCart(event, options = {}) {
  try {
    const runtimeConfig = useRuntimeConfig()
    const nodeEnv = process.env.NODE_ENV
    const cookieHeader = event?.node?.req?.headers?.cookie
    const parsed = readCookieValue(
      typeof cookieHeader === 'string' ? cookieHeader : undefined,
      accountSessionCookieName(nodeEnv),
    )

    if (parsed.status === 'absent') {
      return noAccountSession()
    }

    if (parsed.status !== 'present') {
      return codeFailure(401, 'invalid_session')
    }

    const fetchImpl = options.fetchImpl ?? globalThis.fetch
    const session = await readAccountSession({
      request: event?.node?.req,
      runtimeConfig,
      nodeEnv,
      fetchImpl,
      timeoutMs: options.sessionTimeoutMs,
    })

    if (session.ok !== true) {
      return mapSessionFailure(session.code)
    }

    const sessionHash = sha256Hex(parsed.value)
    const checkoutBinding = createCheckoutBinding({
      sessionHash,
      bffInternalSecret: runtimeConfig?.bffInternalSecret,
    })

    if (!checkoutBinding) {
      return unavailable()
    }

    return await readUpstreamCart({
      fetchImpl,
      timeoutMs: options.timeoutMs,
      accessToken: session.accessToken,
      checkoutBinding,
      secrets: [
        session.accessToken,
        session.refreshToken,
        sessionHash,
        parsed.value,
        typeof cookieHeader === 'string' ? cookieHeader : '',
        runtimeSecret(runtimeConfig),
      ].filter((value) => typeof value === 'string' && value.length > 0),
      apiBase: runtimeConfig?.public?.apiBase,
    })
  } catch {
    return unavailable()
  }
}

async function readUpstreamCart({
  fetchImpl,
  timeoutMs = CART_TIMEOUT_MS,
  accessToken,
  checkoutBinding,
  secrets,
  apiBase,
}) {
  const url = buildApiUrl(apiBase, 'cart')

  if (!url || typeof fetchImpl !== 'function') {
    return unavailable()
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return unavailable()
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  let response

  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    })
  } catch {
    return unavailable()
  } finally {
    clearTimeout(timer)
  }

  let body

  try {
    body = await response.json()
  } catch {
    return unavailable()
  }

  if (containsSensitive(body, secrets)) {
    return unavailable()
  }

  if (response.status === 200) {
    return successBody(body, checkoutBinding)
  }

  return mapUpstreamError(response.status, body)
}

function mapSessionFailure(code) {
  if (code === 'invalid_session') {
    return codeFailure(401, 'invalid_session')
  }

  if (code === 'rate_limited') {
    return codeFailure(429, 'rate_limited')
  }

  if (code === 'session_pending') {
    return codeFailure(503, 'session_pending')
  }

  return unavailable()
}

function mapUpstreamError(status, body) {
  const expected = UPSTREAM_CODES[status]

  if (!expected || !isErrorEnvelope(body, expected)) {
    return unavailable()
  }

  if (status === 401) {
    return codeFailure(401, 'unauthorized')
  }

  if (status === 429) {
    return codeFailure(429, 'rate_limited')
  }

  if (status === 503) {
    return unavailable()
  }

  return unavailable()
}

function successBody(body, checkoutBinding) {
  if (
    typeof checkoutBinding !== 'string' ||
    checkoutBinding.length === 0 ||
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
    body: {
      data: body.data,
      meta: { ...body.meta, checkoutBinding },
    },
  }
}

function noAccountSession() {
  return codeFailure(401, 'no_account_session')
}

function unavailable() {
  return codeFailure(503, 'unavailable')
}

function codeFailure(status, code) {
  return {
    status,
    body: { code },
  }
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
