import { mergeGuestCart } from '../../../utils/cart-merge-bff.js'
import { readAllowedOrigin } from '../../../utils/csrf-bootstrap.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const runtimeConfig = useRuntimeConfig()
  const result = await mergeGuestCart({
    origin: getRequestHeader(event, 'origin'),
    referer: getRequestHeader(event, 'referer'),
    cookieHeader: getRequestHeader(event, 'cookie'),
    csrfToken: getRequestHeader(event, 'x-csrf-token'),
    request: event.node?.req,
    allowedOrigin: readAllowedOrigin({
      env: process.env,
      runtimeConfig,
    }),
    runtimeConfig,
    nodeEnv: process.env.NODE_ENV,
  })

  setResponseStatus(event, result.status)
  return result.body
})
