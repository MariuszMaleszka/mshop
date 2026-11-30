import { bootstrapAccountSessionCsrf } from './bff.js'
import { readSessionCsrf } from './csrf-memory.js'

let inFlight = null

export function hasAccountSessionCsrf() {
  return Boolean(readSessionCsrf())
}

export function requireAccountSessionCsrfForMutation() {
  const csrfSecret = readSessionCsrf()

  if (!csrfSecret) {
    return {
      ok: false,
      status: 403,
      reason: 'missing_csrf',
    }
  }

  return { ok: true, csrfSecret }
}

export function ensureAccountSessionCsrf(options = {}, dependencies = {}) {
  if (hasAccountSessionCsrf()) {
    return Promise.resolve({ ok: true, status: 200, reused: true })
  }

  if (inFlight) {
    return inFlight
  }

  const origin =
    typeof options.origin === 'string'
      ? options.origin
      : typeof globalThis.location?.origin === 'string'
        ? globalThis.location.origin
        : null

  const run = dependencies.bootstrap ?? bootstrapAccountSessionCsrf

  inFlight = Promise.resolve()
    .then(() => {
      if (hasAccountSessionCsrf()) {
        return { ok: true, status: 200, reused: true }
      }

      if (typeof origin !== 'string' || origin.length === 0) {
        return { ok: false, status: 503 }
      }

      return run(origin, dependencies)
    })
    .finally(() => {
      inFlight = null
    })

  return inFlight
}

export function resetAccountSessionCsrfEnsureForTests() {
  inFlight = null
}
