import { gateAccountSession } from '../../../utils/account-session-gate.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const result = await gateAccountSession({
    request: event.node?.req,
    runtimeConfig: useRuntimeConfig(),
    nodeEnv: process.env.NODE_ENV,
  })

  setResponseStatus(event, result.status)
  return result.body
})
