import { buildApiUrl } from '../../composables/use-api.js'
import { isCheckoutBindingValue } from './checkout-binding.js'

/**
 * Places an account checkout through the Nuxt BFF.
 * Caller supplies csrfSecret, checkoutBinding, and Idempotency-Key; browser
 * never sends Bearer or session hash. Guest cookie is never forwarded. No retry.
 */
export async function placeAccountCheckoutFromBff(origin, dependencies = {}) {
  try {
    return await runCheckout(origin, dependencies)
  } catch {
    return unavailableResult(0, 'NETWORK_ERROR')
  }
}

async function runCheckout(origin, dependencies) {
  if (typeof dependencies.csrfSecret !== 'string' || !dependencies.csrfSecret) {
    return unavailableResult(403, 'FORBIDDEN')
  }

  if (
    typeof dependencies.idempotencyKey !== 'string' ||
    dependencies.idempotencyKey.length === 0
  ) {
    return unavailableResult(400, 'VALIDATION_ERROR')
  }

  if (!isCheckoutBindingValue(dependencies.checkoutBinding)) {
    return unavailableResult(409, 'CHECKOUT_CONTEXT_CHANGED')
  }

  const apiBase = nuxtApiBase(origin)

  if (!apiBase) {
    return unavailableResult(503, 'SERVICE_UNAVAILABLE')
  }

  const fetchImpl = resolveFetch(dependencies)

  if (!fetchImpl) {
    return unavailableResult(503, 'SERVICE_UNAVAILABLE')
  }

  const url = buildApiUrl(apiBase, 'checkout')

  if (!url) {
    return unavailableResult(503, 'SERVICE_UNAVAILABLE')
  }

  const init = {
    method: 'POST',
    headers: {
      'X-CSRF-Token': dependencies.csrfSecret,
      'Idempotency-Key': dependencies.idempotencyKey,
      'X-Mshop-Checkout-Binding': dependencies.checkoutBinding,
      'content-type': 'application/json',
    },
    body: JSON.stringify(dependencies.body ?? null),
  }

  return await exchange(fetchImpl, url, init, dependencies)
}

async function exchange(fetchImpl, url, init, dependencies) {
  let response

  try {
    response = await fetchWithOptionalTimeout(
      fetchImpl,
      url,
      init,
      dependencies,
    )
  } catch {
    return unavailableResult(0, 'NETWORK_ERROR')
  }

  let body

  try {
    const text = await response.text()
    body = text === '' ? null : JSON.parse(text)
  } catch {
    return unavailableResult(
      Number.isInteger(response.status) && response.status >= 400
        ? response.status
        : 503,
      'SERVICE_UNAVAILABLE',
    )
  }

  if (response.status === 201) {
    if (!isCheckoutEnvelope(body)) {
      return unavailableResult(503, 'SERVICE_UNAVAILABLE')
    }

    return {
      mode: 'account',
      result: {
        data: body,
        error: null,
        status: 201,
      },
    }
  }

  const code = readCode(body)

  if (response.status === 401 && code === 'no_account_session') {
    // Session disappeared mid-flow — never fall back to guest checkout.
    return unavailableResult(401, 'INVALID_SESSION')
  }

  if (response.status === 401 && code === 'invalid_session') {
    return unavailableResult(401, 'INVALID_SESSION')
  }

  if (response.status === 401 && code === 'unauthorized') {
    return unavailableResult(401, 'UNAUTHORIZED')
  }

  if (response.status === 403 && (code === 'forbidden' || !code)) {
    return unavailableResult(403, 'FORBIDDEN')
  }

  if (response.status === 429 && (code === 'rate_limited' || !code)) {
    return unavailableResult(429, 'RATE_LIMITED')
  }

  if (response.status === 503 && code === 'session_pending') {
    return unavailableResult(503, 'SESSION_PENDING')
  }

  if (response.status === 503) {
    return unavailableResult(503, 'SERVICE_UNAVAILABLE')
  }

  if (
    response.status === 400 ||
    response.status === 404 ||
    response.status === 409
  ) {
    const error = readExpressError(body)

    if (!error) {
      return unavailableResult(response.status, 'SERVICE_UNAVAILABLE')
    }

    return {
      mode: 'account',
      result: {
        data: null,
        error,
        status: response.status,
      },
    }
  }

  return unavailableResult(
    Number.isInteger(response.status) && response.status >= 400
      ? response.status
      : 503,
    'SERVICE_UNAVAILABLE',
  )
}

function unavailableResult(status, code = 'SERVICE_UNAVAILABLE') {
  return {
    mode: 'unavailable',
    result: {
      data: null,
      error: {
        code,
        message: messageFor(code),
      },
      status,
    },
  }
}

function messageFor(code) {
  if (code === 'NETWORK_ERROR') {
    return 'Network request failed'
  }

  if (code === 'RATE_LIMITED') {
    return 'Too many requests'
  }

  if (code === 'FORBIDDEN') {
    return 'Insufficient permissions'
  }

  if (code === 'INVALID_SESSION' || code === 'UNAUTHORIZED') {
    return 'Authentication required'
  }

  if (code === 'SESSION_PENDING') {
    return 'Service unavailable'
  }

  if (code === 'VALIDATION_ERROR') {
    return 'Invalid request data'
  }

  if (code === 'CHECKOUT_CONTEXT_CHANGED') {
    return 'Checkout session context changed. Refresh checkout and try again.'
  }

  return 'Service unavailable'
}

function readExpressError(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const error = body.error

  if (!error || typeof error !== 'object' || Array.isArray(error)) {
    return null
  }

  const code =
    typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
      ? error.code
      : null
  const message =
    typeof error.message === 'string' &&
    error.message.length > 0 &&
    error.message.length <= 300 &&
    !/[\r\n]/.test(error.message)
      ? error.message
      : null

  if (!code || !message) {
    return null
  }

  return { code, message }
}

function readCode(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const keys = Object.keys(body)
  return keys.length === 1 && typeof body.code === 'string' ? body.code : null
}

function isCheckoutEnvelope(body) {
  return (
    Boolean(body) &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    Object.keys(body).length === 2 &&
    Object.hasOwn(body, 'data') &&
    Object.hasOwn(body, 'meta') &&
    body.data &&
    typeof body.data === 'object' &&
    !Array.isArray(body.data) &&
    typeof body.data.id === 'string' &&
    body.meta &&
    typeof body.meta === 'object' &&
    !Array.isArray(body.meta)
  )
}

function resolveFetch(dependencies) {
  const fetchImpl =
    typeof dependencies.fetch === 'function'
      ? dependencies.fetch
      : globalThis.fetch

  return typeof fetchImpl === 'function' ? fetchImpl : null
}

async function fetchWithOptionalTimeout(fetchImpl, url, init, dependencies) {
  const timeoutMs = dependencies.timeoutMs
  const requestInit = {
    ...init,
    credentials: 'include',
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetchImpl(url, requestInit)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  try {
    return await fetchImpl(url, {
      ...requestInit,
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

function nuxtApiBase(origin) {
  if (typeof origin !== 'string') {
    return null
  }

  let url

  try {
    url = new URL(origin)
  } catch {
    return null
  }

  if (
    url.origin !== origin ||
    (url.protocol !== 'http:' && url.protocol !== 'https:')
  ) {
    return null
  }

  return `${url.origin}/api/v1`
}
