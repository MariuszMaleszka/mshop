import { loadAccountOrderFromBff } from '../modules/orders/account-order-client.js'
import { formatAmount } from '../utils/money.js'
import { withGuestSession } from './use-guest-session.js'

export async function loadOrder(request, orderId, options = {}) {
  if (typeof options.origin === 'string' && options.origin.length > 0) {
    const account = await loadAccountOrderFromBff(options.origin, orderId, {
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

  const result = await withGuestSession(request, () =>
    request(`/orders/${orderId}`),
  )
  return withMode(result, 'guest')
}

export function readOrder(result) {
  const order = result?.data?.data

  if (!order || !Array.isArray(order.items)) {
    return null
  }

  return order
}

export function orderLoadMode(result) {
  if (
    result?.mode === 'guest' ||
    result?.mode === 'account' ||
    result?.mode === 'unavailable'
  ) {
    return result.mode
  }

  return null
}

export function displayAmount(value, currency) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return null
  }

  const amount = Number(value)

  if (!Number.isSafeInteger(amount)) {
    return null
  }

  return formatAmount(amount, currency)
}

export function orderErrorMessage(result) {
  const code = result.error?.code ?? 'REQUEST_FAILED'

  if (code === 'INVALID_SESSION') {
    return 'Sesja konta jest nieważna. Zaloguj się ponownie, aby odczytać zamówienie. (INVALID_SESSION)'
  }

  if (code === 'FORBIDDEN') {
    return 'Brak uprawnień do odczytu zamówienia. (FORBIDDEN)'
  }

  if (code === 'RATE_LIMITED') {
    return 'Zbyt wiele prób. Spróbuj ponownie za chwilę. (RATE_LIMITED)'
  }

  if (code === 'SESSION_PENDING' || code === 'SERVICE_UNAVAILABLE') {
    return `Sklep jest chwilowo niedostępny. (${code})`
  }

  if (result.status === 401 || code === 'UNAUTHORIZED') {
    return 'Brak sesji. Nie można odczytać zamówienia. (UNAUTHORIZED)'
  }

  if (result.status === 404 || code === 'NOT_FOUND') {
    return 'Zamówienie jest niedostępne. (NOT_FOUND)'
  }

  return `Nie udało się odczytać zamówienia. (${code})`
}

export function useOrder() {
  const api = useApi()
  const origin = useRequestURL().origin

  return {
    load(orderId) {
      return loadOrder(api.request, orderId, { origin })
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
