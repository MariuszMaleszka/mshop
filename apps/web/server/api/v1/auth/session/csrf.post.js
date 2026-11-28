import { bootstrapAccountSessionCsrf } from '../../../../utils/account-session-csrf.js'
import { readAllowedOrigin } from '../../../../utils/csrf-bootstrap.js'
import { serverInternalSecret } from '../../../../utils/internal-call.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const runtimeConfig = useRuntimeConfig()
  const result = await bootstrapAccountSessionCsrf({
    origin: getRequestHeader(event, 'origin'),
    referer: getRequestHeader(event, 'referer'),
    cookieHeader: getRequestHeader(event, 'cookie'),
    request: event.node?.req,
    allowedOrigin: readAllowedOrigin({
      env: process.env,
      runtimeConfig,
    }),
    secret: serverInternalSecret(runtimeConfig),
    apiBase: runtimeConfig.public?.apiBase,
    nodeEnv: process.env.NODE_ENV,
  })

  setResponseStatus(event, result.status)
  return result.body
})
