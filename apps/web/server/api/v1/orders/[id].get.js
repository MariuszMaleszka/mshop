import { loadAccountOrder } from '../../../utils/order-account-bff.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const result = await loadAccountOrder(event, {
    orderId: getRouterParam(event, 'id'),
  })

  setResponseStatus(event, result.status)
  return result.body
})
