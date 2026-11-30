import { loadAccountCartFromBff } from '../modules/cart/account-cart-client.js'
import { withGuestSession } from './use-guest-session.js'

export async function loadCart(request, options = {}) {
  if (typeof options.origin === 'string' && options.origin.length > 0) {
    const account = await loadAccountCartFromBff(options.origin, {
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    })

    if (account.mode === 'account') {
      return withMode(account.result, 'account')
    }

    if (account.mode === 'unavailable') {
      return withMode(account.result, 'unavailable')
    }

    // Only mode === 'guest' (BFF 401 no_account_session) continues here.
  }

  const result = await withGuestSession(request, () => request('/cart'))
  return withMode(result, 'guest')
}

export function addCartItem(request, productId, quantity) {
  return withGuestSession(request, () =>
    request('/cart/items', {
      method: 'POST',
      body: { productId, quantity },
    }),
  )
}

export function updateCartItem(request, itemId, quantity) {
  return withGuestSession(request, () =>
    request(`/cart/items/${itemId}`, {
      method: 'PATCH',
      body: { quantity },
    }),
  )
}

export function removeCartItem(request, itemId) {
  return withGuestSession(request, () =>
    request(`/cart/items/${itemId}`, { method: 'DELETE' }),
  )
}

export function readCart(result) {
  const cart = result?.data?.data

  if (!cart || !Array.isArray(cart.items)) {
    return null
  }

  return cart
}

export function cartLoadMode(result) {
  if (
    result?.mode === 'guest' ||
    result?.mode === 'account' ||
    result?.mode === 'unavailable'
  ) {
    return result.mode
  }

  return null
}

export function isCartUnavailable(result) {
  return cartLoadMode(result) === 'unavailable'
}

export function useCart() {
  const api = useApi()
  const origin = useRequestURL().origin

  return {
    load() {
      return loadCart(api.request, { origin })
    },
    add(productId, quantity) {
      return addCartItem(api.request, productId, quantity)
    },
    update(itemId, quantity) {
      return updateCartItem(api.request, itemId, quantity)
    },
    remove(itemId) {
      return removeCartItem(api.request, itemId)
    },
  }
}

function withMode(result, mode) {
  if (!result || typeof result !== 'object') {
    return {
      data: null,
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' },
      status: 503,
      mode: 'unavailable',
    }
  }

  return {
    data: result.data ?? null,
    error: result.error ?? null,
    status: result.status,
    mode,
  }
}
