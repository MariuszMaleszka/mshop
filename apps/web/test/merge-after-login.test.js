import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  clearAllCsrfMemory,
  rememberSessionCsrf,
} from '../app/modules/account-login/csrf-memory.js'
import { mergeGuestCartAfterLogin } from '../app/modules/cart/merge-after-login.js'

const origin = 'http://localhost:3000'
const csrfSecret = randomBytes(32).toString('base64url')
const accessToken = 'access-token-must-not-appear'
const sessionHash = 'a'.repeat(64)

function assertSafe(result) {
  const visible = JSON.stringify(result)
  assert.equal(visible.includes(csrfSecret), false)
  assert.equal(visible.includes(accessToken), false)
  assert.equal(visible.includes(sessionHash), false)
}

function json(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return body === undefined ? '' : JSON.stringify(body)
    },
  }
}

describe('mergeGuestCartAfterLogin', () => {
  it('posts with session csrf from memory and credentials include', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(csrfSecret)
    const calls = []

    const result = await mergeGuestCartAfterLogin(origin, {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return json(200, { code: 'processed' })
      },
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${origin}/api/v1/cart/merge`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.credentials, 'include')
    assert.equal(calls[0].init.body, undefined)
    assert.equal(headerValue(calls[0].init, 'x-csrf-token'), csrfSecret)
    assert.equal(headerValue(calls[0].init, 'authorization'), null)
    assert.equal(
      headerValue(calls[0].init, 'x-mshop-account-session-hash'),
      null,
    )
    assert.deepEqual(result, { code: 'processed' })
    assertSafe(result)
  })

  it('returns skipped without a request when csrf memory is empty', async () => {
    clearAllCsrfMemory()
    const calls = []
    const result = await mergeGuestCartAfterLogin(origin, {
      fetch: async (url, init) => {
        calls.push({ url: String(url), init })
        return json(200, { code: 'processed' })
      },
    })

    assert.equal(calls.length, 0)
    assert.deepEqual(result, { code: 'skipped', reason: 'missing_csrf' })
    assertSafe(result)
  })

  it('maps processed and skipped success bodies', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(csrfSecret)

    const processed = await mergeGuestCartAfterLogin(origin, {
      fetch: async () => json(200, { code: 'processed' }),
    })
    const skipped = await mergeGuestCartAfterLogin(origin, {
      fetch: async () => json(200, { code: 'skipped' }),
    })

    assert.deepEqual(processed, { code: 'processed' })
    assert.deepEqual(skipped, { code: 'skipped' })
  })

  it('maps 401, 403, 429, and 503 without throwing', async () => {
    for (const status of [401, 403, 429, 503]) {
      clearAllCsrfMemory()
      rememberSessionCsrf(csrfSecret)
      const result = await mergeGuestCartAfterLogin(origin, {
        fetch: async () =>
          json(status, { code: 'forbidden', accessToken, sessionHash }),
      })

      assert.deepEqual(result, { code: 'failed', status })
      assertSafe(result)
    }
  })

  it('maps transport errors and invalid json without throwing', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(csrfSecret)

    const transport = await mergeGuestCartAfterLogin(origin, {
      fetch: async () => {
        throw new Error('network down')
      },
    })
    const invalidJson = await mergeGuestCartAfterLogin(origin, {
      fetch: async () => ({
        ok: true,
        status: 200,
        async text() {
          return '{not-json'
        },
      }),
    })

    assert.deepEqual(transport, { code: 'failed', status: 503 })
    assert.deepEqual(invalidJson, { code: 'failed', status: 200 })
    assertSafe(transport)
    assertSafe(invalidJson)
  })

  it('maps unexpected success payloads without throwing', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(csrfSecret)

    const unexpected = await mergeGuestCartAfterLogin(origin, {
      fetch: async () => json(200, { code: 'merged', accessToken, csrfSecret }),
    })
    const empty = await mergeGuestCartAfterLogin(origin, {
      fetch: async () => json(200, {}),
    })

    assert.deepEqual(unexpected, { code: 'failed', status: 503 })
    assert.deepEqual(empty, { code: 'failed', status: 503 })
    assertSafe(unexpected)
  })

  it('treats timeout as a soft failure and never throws', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(csrfSecret)

    const result = await mergeGuestCartAfterLogin(origin, {
      timeoutMs: 25,
      fetch: async (_url, init) => {
        assert.equal(init.signal instanceof AbortSignal, true)

        if (init.signal.aborted) {
          throw new Error('aborted')
        }

        await new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'))
            },
            { once: true },
          )
        })
      },
    })

    assert.deepEqual(result, { code: 'failed', status: 503 })
    assertSafe(result)
  })

  it('swallows unexpected csrf helper failures', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(csrfSecret)

    const result = await mergeGuestCartAfterLogin(null, {
      fetch: async () => json(200, { code: 'processed' }),
    })

    assert.deepEqual(result, { code: 'failed', status: 503 })
    assertSafe(result)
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

  const found = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )
  return found ? found[1] : null
}
