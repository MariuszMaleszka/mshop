import { loadAccountCart } from '../../../utils/cart-account-bff.js'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const result = await loadAccountCart(event)
  setResponseStatus(event, result.status)
  return result.body
})
