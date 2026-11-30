import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  clearAllCsrfMemory,
  clearLoginChallengeCsrf,
  clearSessionCsrf,
  readLoginChallengeCsrf,
  readSessionCsrf,
  rememberLoginChallengeCsrf,
  rememberSessionCsrf,
} from '../app/modules/account-login/csrf-memory.js'
import {
  bootstrapLoginCsrf,
  submitAccountLogin,
  submitAccountLogout,
} from '../app/modules/account-login/bff.js'

const origin = 'http://localhost:3000'
const challenge = randomBytes(32).toString('base64url')
const session = randomBytes(32).toString('base64url')

describe('csrf memory separation', () => {
  it('keeps challenge and session secrets in independent slots', () => {
    clearAllCsrfMemory()
    rememberLoginChallengeCsrf(challenge)
    rememberSessionCsrf(session)

    assert.equal(readLoginChallengeCsrf(), challenge)
    assert.equal(readSessionCsrf(), session)

    clearLoginChallengeCsrf()
    assert.equal(readLoginChallengeCsrf(), null)
    assert.equal(readSessionCsrf(), session)

    clearSessionCsrf()
    assert.equal(readSessionCsrf(), null)
  })

  it('login page unmount clearer removes only the login challenge', async () => {
    clearAllCsrfMemory()
    await bootstrapLoginCsrf(origin, {
      fetch: async () => json(200, { csrfSecret: challenge }),
    })
    const loggedIn = await submitAccountLogin(
      origin,
      { email: 'user@example.com', password: 'secret' },
      {
        fetch: async () => json(200, { csrfSecret: session }),
      },
    )

    assert.equal(loggedIn.ok, true)
    assert.equal(readLoginChallengeCsrf(), null)
    assert.equal(readSessionCsrf(), session)

    // Same clearer used by login.vue onUnmounted.
    clearLoginChallengeCsrf()

    assert.equal(readLoginChallengeCsrf(), null)
    assert.equal(readSessionCsrf(), session)
  })

  it('keeps session csrf available for a following mutation after login', async () => {
    clearAllCsrfMemory()
    const loginChallenge = randomBytes(32).toString('base64url')
    const sessionSecret = randomBytes(32).toString('base64url')

    const bootstrapped = await bootstrapLoginCsrf(origin, {
      fetch: async () => json(200, { csrfSecret: loginChallenge }),
    })
    assert.equal(bootstrapped.ok, true)

    const loggedIn = await submitAccountLogin(
      origin,
      { email: 'user@example.com', password: 'secret' },
      {
        fetch: async () => json(200, { csrfSecret: sessionSecret }),
      },
    )
    assert.equal(loggedIn.ok, true)
    assert.equal(readSessionCsrf(), sessionSecret)

    clearLoginChallengeCsrf()
    assert.equal(readSessionCsrf(), sessionSecret)
  })

  it('logout clears session csrf explicitly', async () => {
    clearAllCsrfMemory()
    rememberSessionCsrf(session)
    rememberLoginChallengeCsrf(challenge)

    const result = await submitAccountLogout(origin, {
      fetch: async () => json(200, { code: 'logged_out' }),
    })

    assert.equal(result.ok, true)
    assert.equal(readSessionCsrf(), null)
    assert.equal(readLoginChallengeCsrf(), null)
  })
})

function json(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
    },
  }
}
