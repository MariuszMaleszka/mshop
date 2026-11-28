import {
  handleDiscardLoginSession,
  DISCARD_LOGIN_SESSION_PATH,
} from './discard-login-session.js'
import { issueLoginChallenge, LOGIN_CHALLENGE_PATH } from './issue-challenge.js'
import {
  handleInspectAccountSession,
  INSPECT_ACCOUNT_SESSION_PATH,
} from './inspect-account-session-route.js'
import { handleInternalLogin, INTERNAL_LOGIN_PATH } from './internal-login.js'
import {
  handleLogoutAccountSession,
  LOGOUT_ACCOUNT_SESSION_PATH,
} from './logout-account-session-route.js'
import {
  handleRotateAccountSessionCsrf,
  ROTATE_ACCOUNT_SESSION_CSRF_PATH,
} from './rotate-account-session-csrf-route.js'

export function registerLoginChallengeRoutes(app, dependencies) {
  app.post(LOGIN_CHALLENGE_PATH, async (request, response) => {
    const result = await issueLoginChallenge(request, dependencies)
    response.status(result.status).json(result.body)
  })

  app.post(INTERNAL_LOGIN_PATH, async (request, response) => {
    const result = await handleInternalLogin(request, dependencies)
    response.status(result.status).json(result.body)
  })

  app.post(DISCARD_LOGIN_SESSION_PATH, async (request, response) => {
    const result = await handleDiscardLoginSession(request, dependencies)
    response.status(result.status).json(result.body)
  })

  app.post(INSPECT_ACCOUNT_SESSION_PATH, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const result = await handleInspectAccountSession(request, dependencies)
    response.status(result.status).json(result.body)
  })

  app.post(LOGOUT_ACCOUNT_SESSION_PATH, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const result = await handleLogoutAccountSession(request, dependencies)
    response.status(result.status).json(result.body)
  })

  app.post(ROTATE_ACCOUNT_SESSION_CSRF_PATH, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const result = await handleRotateAccountSessionCsrf(request, dependencies)
    response.status(result.status).json(result.body)
  })
}
