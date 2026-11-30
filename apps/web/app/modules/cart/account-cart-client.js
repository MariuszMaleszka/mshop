import { buildApiUrl } from '../../composables/use-api.js'

const GUEST_ELIGIBLE = new Set(['no_account_session'])

/**
 * Loads the account cart from the Nuxt BFF.
 * Returns mode: account | guest | unavailable.
 */
export async function loadAccountCartFromBff(origin, dependencies = {}) {
  try {
    return await runLoad(origin, dependencies)
  } catch {
    return unavailableResult(503)
  }
}

async function runLoad(origin, dependencies) {
  const apiBase = nuxtApiBase(origin)

  if (!apiBase) {
    return unavailableResult(503)
  }

  const fetchImpl =
    typeof dependencies.fetch === 'function'
      ? dependencies.fetch
      : globalThis.fetch

  if (typeof fetchImpl !== 'function') {
    return unavailableResult(503)
  }

  const url = buildApiUrl(apiBase, 'cart')

  if (!url) {
    return unavailableResult(503)
  }

  let response

  try {
    response = await fetchWithOptionalTimeout(fetchImpl, url, dependencies)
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
    if (!isCartEnvelope(body)) {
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

  // Unexpected status, missing/unknown code, or malformed error body.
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

  return 'Service unavailable'
}

function readCode(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const keys = Object.keys(body)
  return keys.length === 1 && typeof body.code === 'string' ? body.code : null
}

function isCartEnvelope(body) {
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
    Array.isArray(body.data.items) &&
    body.meta &&
    typeof body.meta === 'object' &&
    !Array.isArray(body.meta)
  )
}

async function fetchWithOptionalTimeout(fetchImpl, url, dependencies) {
  const timeoutMs = dependencies.timeoutMs
  const init = {
    method: 'GET',
    credentials: 'include',
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetchImpl(url, init)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  try {
    return await fetchImpl(url, {
      ...init,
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
