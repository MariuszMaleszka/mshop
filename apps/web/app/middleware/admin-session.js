import { runAdminSessionGate } from '../modules/account-login/session-gate.js'

export default defineNuxtRouteMiddleware(async () => {
  const decision = await runAdminSessionGate(useRequestFetch())

  if (decision === 'login') {
    return navigateTo('/login')
  }
})
