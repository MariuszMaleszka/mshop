let loginChallengeSecret = null
let sessionCsrfSecret = null

export function rememberLoginChallengeCsrf(value) {
  loginChallengeSecret = isCsrfSecret(value) ? value : null
}

export function readLoginChallengeCsrf() {
  return loginChallengeSecret
}

export function clearLoginChallengeCsrf() {
  loginChallengeSecret = null
}

export function rememberSessionCsrf(value) {
  sessionCsrfSecret = isCsrfSecret(value) ? value : null
}

export function readSessionCsrf() {
  return sessionCsrfSecret
}

export function clearSessionCsrf() {
  sessionCsrfSecret = null
}

/** Clears both slots. Prefer the specific clearers in production code. */
export function clearAllCsrfMemory() {
  loginChallengeSecret = null
  sessionCsrfSecret = null
}

function isCsrfSecret(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}
