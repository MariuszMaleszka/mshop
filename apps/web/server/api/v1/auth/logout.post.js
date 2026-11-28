import { logoutAccount } from '../../../utils/account-logout.js'
import { readAllowedOrigin } from '../../../utils/csrf-bootstrap.js'
import { serverInternalSecret } from '../../../utils/internal-call.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const runtimeConfig = useRuntimeConfig()
  const result = await logoutAccount({
    origin: getRequestHeader(event, 'origin'),
    referer: getRequestHeader(event, 'referer'),
    cookieHeader: getRequestHeader(event, 'cookie'),
    csrfToken: getRequestHeader(event, 'x-csrf-token'),
    request: event.node?.req,
    allowedOrigin: readAllowedOrigin({
      env: process.env,
      runtimeConfig,
    }),
    secret: serverInternalSecret(runtimeConfig),
    apiBase: runtimeConfig.public?.apiBase,
    nodeEnv: process.env.NODE_ENV,
  })

  if (result.clearSession && result.sessionCookie) {
    deleteCookie(
      event,
      result.sessionCookie.name,
      result.sessionCookie.options,
    )
  }

  setResponseStatus(event, result.status)
  return result.body
})
