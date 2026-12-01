import { placeAccountCheckout } from '../../utils/checkout-account-bff.js'
import { readAllowedOrigin } from '../../utils/csrf-bootstrap.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const runtimeConfig = useRuntimeConfig()
  const result = await placeAccountCheckout({
    origin: getRequestHeader(event, 'origin'),
    referer: getRequestHeader(event, 'referer'),
    cookieHeader: getRequestHeader(event, 'cookie'),
    csrfToken: getRequestHeader(event, 'x-csrf-token'),
    checkoutBinding: getRequestHeader(event, 'x-mshop-checkout-binding'),
    idempotencyKey: getRequestHeader(event, 'idempotency-key'),
    request: event.node?.req,
    allowedOrigin: readAllowedOrigin({
      env: process.env,
      runtimeConfig,
    }),
    runtimeConfig,
    nodeEnv: process.env.NODE_ENV,
    body: await readBody(event).catch(() => null),
  })

  setResponseStatus(event, result.status)
  return result.body
})
