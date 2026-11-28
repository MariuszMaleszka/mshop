import { requestApi } from '../../composables/use-api.js'
import { requireAccountSessionCsrfForMutation } from '../account-login/ensure-session-csrf.js'

const MERGE_TIMEOUT_MS = 8000
const SUCCESS_CODES = new Set(['processed', 'skipped'])

export async function mergeGuestCartAfterLogin(origin, dependencies = {}) {
  try {
    return await runMerge(origin, dependencies)
  } catch {
    return failure(503)
  }
}

async function runMerge(origin, dependencies) {
  let csrf

  try {
    csrf = requireAccountSessionCsrfForMutation()
  } catch {
    return failure(403)
  }

  if (!csrf || csrf.ok !== true || typeof csrf.csrfSecret !== 'string') {
    return skipped('missing_csrf')
  }

  const timeoutMs = resolveTimeout(dependencies.timeoutMs)
  const fetchImpl =
    typeof dependencies.fetch === 'function'
      ? dependencies.fetch
      : globalThis.fetch

  if (typeof fetchImpl !== 'function') {
    return failure(503)
  }

  const apiBase = nuxtApiBase(origin)

  if (!apiBase) {
    return failure(503)
  }

  const result = await requestApi(
    apiBase,
    'cart/merge',
    {
      method: 'POST',
      headers: {
        'X-CSRF-Token': csrf.csrfSecret,
      },
    },
    {
      fetch: (url, init) => fetchWithTimeout(fetchImpl, url, init, timeoutMs),
    },
  )

  return mapMergeResult(result)
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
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

function mapMergeResult(result) {
  if (!result || typeof result !== 'object') {
    return failure(503)
  }

  const status =
    typeof result.status === 'number' && Number.isFinite(result.status)
      ? result.status
      : 503

  if (status === 200 && !result.error) {
    const code = readMergeCode(result.data)

    if (SUCCESS_CODES.has(code)) {
      return { code }
    }

    return failure(503)
  }

  if (status === 401 || status === 403 || status === 429 || status === 503) {
    return failure(status)
  }

  if (status === 0 || result.error) {
    return failure(status === 0 ? 503 : status)
  }

  return failure(status >= 400 ? status : 503)
}

function readMergeCode(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null
  }

  const keys = Object.keys(body)

  if (keys.length !== 1 || !keys.includes('code')) {
    return null
  }

  return typeof body.code === 'string' ? body.code : null
}

function skipped(reason) {
  return {
    code: 'skipped',
    reason,
  }
}

function failure(status) {
  return {
    code: 'failed',
    status,
  }
}

function resolveTimeout(value) {
  if (Number.isFinite(value) && value > 0 && value <= MERGE_TIMEOUT_MS) {
    return value
  }

  return MERGE_TIMEOUT_MS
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
