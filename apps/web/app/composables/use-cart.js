import { notifyShopCartChanged } from '../components/shop/cart-count.js'
import {
  hasAccountSessionCsrf,
  ensureAccountSessionCsrf,
  requireAccountSessionCsrfForMutation,
} from '../modules/account-login/ensure-session-csrf.js'
import {
  loadAccountCartFromBff,
  mutateAccountCartFromBff,
} from '../modules/cart/account-cart-client.js'
import { isCheckoutBindingValue } from '../modules/checkout/checkout-binding.js'
import { withGuestSession } from './use-guest-session.js'

export async function loadCart(request, options = {}) {
  if (typeof options.origin === 'string' && options.origin.length > 0) {
    const account = await loadAccountCartFromBff(options.origin, {
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    })

    if (account.mode === 'account') {
      return withMode(account.result, 'account', account.checkoutBinding)
    }

    if (account.mode === 'unavailable') {
      return withMode(account.result, 'unavailable')
    }

    // Only mode === 'guest' (BFF 401 no_account_session) continues here.
  }

  const result = await withGuestSession(request, () => request('/cart'))
  return withMode(result, 'guest')
}

export function addCartItem(request, productId, quantity, options = {}) {
  return mutateCartItem(request, {
    method: 'POST',
    productId,
    quantity,
    ...options,
  })
}

export function updateCartItem(request, itemId, quantity, options = {}) {
  return mutateCartItem(request, {
    method: 'PATCH',
    itemId,
    quantity,
    ...options,
  })
}

export function removeCartItem(request, itemId, options = {}) {
  return mutateCartItem(request, {
    method: 'DELETE',
    itemId,
    ...options,
  })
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
      return addCartItem(api.request, productId, quantity, { origin })
    },
    update(itemId, quantity) {
      return updateCartItem(api.request, itemId, quantity, { origin })
    },
    remove(itemId) {
      return removeCartItem(api.request, itemId, { origin })
    },
  }
}

async function mutateCartItem(request, options) {
  const origin =
    typeof options.origin === 'string' && options.origin.length > 0
      ? options.origin
      : null

  if (!origin) {
    return guestCartMutation(request, options)
  }

  if (!hasAccountSessionCsrf()) {
    const probe = await loadAccountCartFromBff(origin, {
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    })

    if (probe.mode === 'guest') {
      return guestCartMutation(request, options)
    }

    if (probe.mode === 'unavailable') {
      return withMode(probe.result, 'unavailable')
    }
  }

  return accountCartMutation(request, options, origin)
}

async function accountCartMutation(request, options, origin) {
  const ensure =
    typeof options.ensureCsrf === 'function'
      ? options.ensureCsrf
      : ensureAccountSessionCsrf

  let ensured

  try {
    ensured = await ensure(
      { origin },
      {
        fetch: options.fetch,
        bootstrap: options.bootstrapCsrf,
      },
    )
  } catch {
    return withMode(unavailableClientResult(503), 'unavailable')
  }

  if (!ensured || ensured.ok !== true) {
    return withMode(
      unavailableClientResult(
        Number.isInteger(ensured?.status) ? ensured.status : 503,
        statusToUnavailableCode(ensured?.status),
      ),
      'unavailable',
    )
  }

  let csrf

  try {
    csrf = requireAccountSessionCsrfForMutation()
  } catch {
    return withMode(unavailableClientResult(403, 'FORBIDDEN'), 'unavailable')
  }

  if (!csrf || csrf.ok !== true || typeof csrf.csrfSecret !== 'string') {
    return withMode(unavailableClientResult(403, 'FORBIDDEN'), 'unavailable')
  }

  const mutated = await mutateAccountCartFromBff(origin, {
    method: options.method,
    productId: options.productId,
    quantity: options.quantity,
    itemId: options.itemId,
    csrfSecret: csrf.csrfSecret,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
  })

  if (mutated.mode === 'guest') {
    return guestCartMutation(request, options)
  }

  if (mutated.mode === 'unavailable') {
    return withMode(mutated.result, 'unavailable')
  }

  if (mutated.mode !== 'account' || !mutated.result) {
    return withMode(unavailableClientResult(503), 'unavailable')
  }

  if (mutated.result.error) {
    return withMode(mutated.result, 'account')
  }

  notifySuccess(options)
  return withMode(mutated.result, 'account')
}

async function guestCartMutation(request, options) {
  const result = await withGuestSession(request, () =>
    guestRequest(request, options),
  )

  if (!result?.error) {
    notifySuccess(options)
  }

  return withMode(result, 'guest')
}

function guestRequest(request, options) {
  if (options.method === 'POST') {
    return request('/cart/items', {
      method: 'POST',
      body: { productId: options.productId, quantity: options.quantity },
    })
  }

  if (options.method === 'PATCH') {
    return request(`/cart/items/${options.itemId}`, {
      method: 'PATCH',
      body: { quantity: options.quantity },
    })
  }

  return request(`/cart/items/${options.itemId}`, { method: 'DELETE' })
}

function notifySuccess(options) {
  const notify =
    typeof options.notify === 'function'
      ? options.notify
      : notifyShopCartChanged

  try {
    notify()
  } catch {
    // Cart state is already updated; badge refresh is best-effort.
  }
}

function unavailableClientResult(status, code = 'SERVICE_UNAVAILABLE') {
  return {
    data: null,
    error: {
      code,
      message: unavailableMessage(code),
    },
    status,
  }
}

function statusToUnavailableCode(status) {
  if (status === 401) {
    return 'UNAUTHORIZED'
  }

  if (status === 403) {
    return 'FORBIDDEN'
  }

  if (status === 429) {
    return 'RATE_LIMITED'
  }

  return 'SERVICE_UNAVAILABLE'
}

function unavailableMessage(code) {
  if (code === 'RATE_LIMITED') {
    return 'Too many requests'
  }

  if (code === 'FORBIDDEN') {
    return 'Insufficient permissions'
  }

  if (code === 'UNAUTHORIZED' || code === 'INVALID_SESSION') {
    return 'Authentication required'
  }

  return 'Service unavailable'
}

function withMode(result, mode, checkoutBinding = null) {
  if (!result || typeof result !== 'object') {
    return {
      data: null,
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' },
      status: 503,
      mode: 'unavailable',
      checkoutBinding: null,
    }
  }

  return {
    data: result.data ?? null,
    error: result.error ?? null,
    status: result.status,
    mode,
    checkoutBinding:
      mode === 'account' && isCheckoutBindingValue(checkoutBinding)
        ? checkoutBinding
        : null,
  }
}
