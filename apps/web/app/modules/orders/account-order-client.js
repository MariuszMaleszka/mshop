import { buildApiUrl } from '../../composables/use-api.js'

const GUEST_ELIGIBLE = new Set(['no_account_session'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Loads an account order from the Nuxt BFF.
 * Returns mode: account | guest | unavailable.
 * Browser never sends Bearer or session hash.
 */
export async function loadAccountOrderFromBff(
  origin,
  orderId,
  dependencies = {},
) {
  try {
    return await runLoad(origin, orderId, dependencies)
  } catch {
    return unavailableResult(503)
  }
}

async function runLoad(origin, orderId, dependencies) {
  if (typeof orderId !== 'string' || !UUID.test(orderId)) {
    return {
      mode: 'account',
      result: {
        data: null,
        error: { code: 'NOT_FOUND', message: 'Resource not found' },
        status: 404,
      },
    }
  }

  const apiBase = nuxtApiBase(origin)

  if (!apiBase) {
    return unavailableResult(503)
  }

  const fetchImpl = resolveFetch(dependencies)

  if (!fetchImpl) {
    return unavailableResult(503)
  }

  const url = buildApiUrl(apiBase, `orders/${orderId}`)

  if (!url) {
    return unavailableResult(503)
  }

  return await exchange(fetchImpl, url, { method: 'GET' }, dependencies)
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
    return unavailableResult(503)
  }

  let body

  try {
    const text = await response.text()
    body = text === '' ? null : JSON.parse(text)
  } catch {
    return unavailableResult(response.status || 503)
  }

  if (response.status === 200) {
    if (!isOrderEnvelope(body)) {
      return unavailableResult(503)
    }

    return {
      mode: 'account',
      result: {
        data: body,
        error: null,
        status: 200,
      },
    }
  }

  const code = readCode(body)

  if (response.status === 401 && code && GUEST_ELIGIBLE.has(code)) {
    return { mode: 'guest' }
  }

  if (response.status === 401 && code === 'invalid_session') {
    return unavailableResult(401, 'INVALID_SESSION')
  }

  if (response.status === 401 && code === 'unauthorized') {
    return unavailableResult(401, 'UNAUTHORIZED')
  }

  if (response.status === 403) {
    return unavailableResult(403, 'FORBIDDEN')
  }

  if (response.status === 429) {
    return unavailableResult(429, 'RATE_LIMITED')
  }

  if (response.status === 503 && code === 'session_pending') {
    return unavailableResult(503, 'SESSION_PENDING')
  }

  if (response.status === 503) {
    return unavailableResult(503, 'SERVICE_UNAVAILABLE')
  }

  if (response.status === 400 || response.status === 404) {
    const error = readExpressError(body)

    if (!error) {
      return unavailableResult(response.status)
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

  if (code === 'NOT_FOUND') {
    return 'Resource not found'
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

function isOrderEnvelope(body) {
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
    Array.isArray(body.data.items) &&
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
