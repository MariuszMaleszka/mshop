import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import { submitAccountLogout } from '../app/modules/account-login/bff.js'
import {
  clearAllCsrfMemory,
  readSessionCsrf,
  rememberSessionCsrf,
} from '../app/modules/account-login/csrf-memory.js'
import {
  ensureAccountSessionCsrf,
  hasAccountSessionCsrf,
  requireAccountSessionCsrfForMutation,
  resetAccountSessionCsrfEnsureForTests,
} from '../app/modules/account-login/ensure-session-csrf.js'

const origin = 'http://localhost:3000'
const csrfSecret = randomBytes(32).toString('base64url')
const nextCsrf = randomBytes(32).toString('base64url')

describe('account session csrf ensure', () => {
  function reset() {
    resetAccountSessionCsrfEnsureForTests()
    clearAllCsrfMemory()
  }

  it('skips rotation when a CSRF secret is already available', async () => {
    reset()
    rememberSessionCsrf(csrfSecret)
    let calls = 0

    const result = await ensureAccountSessionCsrf(
      { origin },
      {
        bootstrap: async () => {
          calls += 1
          return { ok: true, status: 200 }
        },
      },
    )

    assert.equal(result.ok, true)
    assert.equal(result.reused, true)
    assert.equal(calls, 0)
    assert.equal(readSessionCsrf(), csrfSecret)
  })

  it('does not rotate again for repeated ensure calls after success', async () => {
    reset()
    let calls = 0
    const bootstrap = async () => {
      calls += 1
      rememberSessionCsrf(nextCsrf)
      return { ok: true, status: 200 }
    }

    const first = await ensureAccountSessionCsrf({ origin }, { bootstrap })
    const second = await ensureAccountSessionCsrf({ origin }, { bootstrap })

    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(second.reused, true)
    assert.equal(calls, 1)
    assert.equal(readSessionCsrf(), nextCsrf)
  })

  it('single-flights parallel ensure calls in the same tab', async () => {
    reset()
    let calls = 0
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })

    const bootstrap = async () => {
      calls += 1
      await gate
      rememberSessionCsrf(nextCsrf)
      return { ok: true, status: 200 }
    }

    const first = ensureAccountSessionCsrf({ origin }, { bootstrap })
    const second = ensureAccountSessionCsrf({ origin }, { bootstrap })
    release()
    const [a, b] = await Promise.all([first, second])

    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(calls, 1)
    assert.equal(readSessionCsrf(), nextCsrf)
  })

  it('does not clear CSRF memory on bootstrap failure and allows controlled retry', async () => {
    reset()
    let calls = 0

    const failed = await ensureAccountSessionCsrf(
      { origin },
      {
        bootstrap: async () => {
          calls += 1
          return { ok: false, status: 503, message: 'unavailable' }
        },
      },
    )

    assert.equal(failed.ok, false)
    assert.equal(failed.status, 503)
    assert.equal(calls, 1)
    assert.equal(readSessionCsrf(), null)
    assert.equal(hasAccountSessionCsrf(), false)

    const retried = await ensureAccountSessionCsrf(
      { origin },
      {
        bootstrap: async () => {
          calls += 1
          rememberSessionCsrf(nextCsrf)
          return { ok: true, status: 200 }
        },
      },
    )

    assert.equal(retried.ok, true)
    assert.equal(calls, 2)
    assert.equal(readSessionCsrf(), nextCsrf)
  })

  it('does not auto-retry bootstrap failures in a loop', async () => {
    reset()
    const statuses = [401, 429, 503]
    let calls = 0

    for (const status of statuses) {
      const result = await ensureAccountSessionCsrf(
        { origin },
        {
          bootstrap: async () => {
            calls += 1
            return { ok: false, status }
          },
        },
      )
      assert.equal(result.ok, false)
      assert.equal(result.status, status)
    }

    assert.equal(calls, 3)
  })

  it('blocks protected mutations without a CSRF secret and does not fetch', async () => {
    reset()
    const guard = requireAccountSessionCsrfForMutation()
    assert.equal(guard.ok, false)
    assert.equal(guard.reason, 'missing_csrf')

    let calls = 0
    const logout = await submitAccountLogout(origin, {
      fetch: async () => {
        calls += 1
        return {
          ok: false,
          status: 403,
          async text() {
            return '{}'
          },
        }
      },
    })

    assert.equal(logout.ok, false)
    assert.equal(logout.status, 403)
    assert.equal(calls, 0)
  })

  it('logout uses the current CSRF secret and clears memory on success', async () => {
    reset()
    rememberSessionCsrf(csrfSecret)
    const calls = []

    const result = await submitAccountLogout(origin, {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({ code: 'logged_out' })
          },
        }
      },
    })

    assert.equal(result.ok, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${origin}/api/v1/auth/logout`)
    assert.equal(headerValue(calls[0].init, 'x-csrf-token'), csrfSecret)
    assert.equal(readSessionCsrf(), null)
  })
})

function headerValue(init, name) {
  const headers = init?.headers
  if (!headers) {
    return null
  }
  if (typeof headers.get === 'function') {
    return headers.get(name)
  }
  const key = Object.keys(headers).find(
    (entry) => entry.toLowerCase() === name.toLowerCase(),
  )
  return key ? headers[key] : null
}
