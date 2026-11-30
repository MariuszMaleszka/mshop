import { mutateAccountCart } from '../../../../utils/cart-account-mutation-bff.js'
import { readAllowedOrigin } from '../../../../utils/csrf-bootstrap.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const runtimeConfig = useRuntimeConfig()
  const result = await mutateAccountCart({
    method: 'PATCH',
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
    itemId: getRouterParam(event, 'id'),
    body: await readBody(event).catch(() => null),
  })

  setResponseStatus(event, result.status)
  return result.body
})
