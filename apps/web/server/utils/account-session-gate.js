import { accountSessionGateDecision } from '../../app/modules/account-login/session-gate.js'
import { readAccountSession } from './read-account-session.js'

export async function gateAccountSession(options) {
  const session = await readAccountSession(options)

  if (session.ok === true) {
    return {
      status: 200,
      body: { code: 'ready' },
    }
  }

  if (session.code === 'invalid_session') {
    return {
      status: 401,
      body: { code: 'invalid_session' },
    }
  }

  if (session.code === 'rate_limited') {
    return {
      status: 429,
      body: { code: 'rate_limited' },
    }
  }

  if (session.code === 'session_pending') {
    return {
      status: 503,
      body: { code: 'session_pending' },
    }
  }

  return {
    status: 503,
    body: { code: 'unavailable' },
  }
}

export { accountSessionGateDecision }
