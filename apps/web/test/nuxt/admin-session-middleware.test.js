import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import adminSessionMiddleware from '../../app/middleware/admin-session.js'
import OrdersPage from '../../app/pages/admin/orders.vue'
import LoginPage from '../../app/pages/login.vue'
import {
  assertNoSecrets,
  installFetch,
  jsonResponse,
  settle,
  SESSION_GATE_URL,
  withSecrets,
} from './admin-page-harness.js'

const LIST_URL =
  'http://localhost:3000/api/v1/admin/orders?page=1&limit=20&sortBy=createdAt&sortOrder=desc'
const CSRF_URL = 'http://localhost:3000/api/v1/auth/csrf'

const requestFetchMock = vi.fn()

mockNuxtImport('useRequestFetch', () => {
  return () => requestFetchMock
})

const navigateToMock = mockNuxtImport('navigateTo', () =>
  vi.fn(() => Promise.resolve()),
)

describe('admin session middleware', () => {
  const wrappers = []

  beforeEach(() => {
    requestFetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    navigateToMock.mockClear()
    for (const wrapper of wrappers.splice(0)) {
      wrapper.unmount()
    }
  })

  it('redirects to login when the session gate returns 401', async () => {
    requestFetchMock.mockRejectedValue({ statusCode: 401 })

    await adminSessionMiddleware()

    expect(requestFetchMock).toHaveBeenCalledWith('/api/v1/auth/session')
    expect(navigateToMock).toHaveBeenCalledWith('/login')
  })

  it('redirects to login for an expired session response', async () => {
    requestFetchMock.mockRejectedValue({
      statusCode: 401,
      data: { code: 'invalid_session' },
    })

    await adminSessionMiddleware()

    expect(navigateToMock).toHaveBeenCalledWith('/login')
  })

  it('allows navigation when the session is ready', async () => {
    requestFetchMock.mockResolvedValue({ code: 'ready' })
    const pending = installFetch(jsonResponse(200, listBody()), {
      sessionStatus: 200,
    })

    await adminSessionMiddleware()

    expect(requestFetchMock).toHaveBeenCalledWith('/api/v1/auth/session')
    expect(navigateToMock).not.toHaveBeenCalled()

    const wrapper = await mountSuspended(OrdersPage, { route: '/admin/orders' })
    wrappers.push(wrapper)
    await settle()

    expect(pending.calls.some((call) => call.url === LIST_URL)).toBe(true)
    expect(wrapper.text()).toContain('Zamówienia')
    assertNoSecrets(wrapper)
  })

  it('does not redirect to login when the session gate returns 503', async () => {
    requestFetchMock.mockRejectedValue({ statusCode: 503 })

    await adminSessionMiddleware()

    expect(requestFetchMock).toHaveBeenCalledWith('/api/v1/auth/session')
    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('does not redirect to login when the session gate transport fails', async () => {
    requestFetchMock.mockRejectedValue(new TypeError('fetch failed'))

    await adminSessionMiddleware()

    expect(requestFetchMock).toHaveBeenCalledWith('/api/v1/auth/session')
    expect(navigateToMock).not.toHaveBeenCalled()
  })

  it('does not run the admin session gate on the login page', async () => {
    const calls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push({ url: String(url), init })
        if (String(url) === CSRF_URL) {
          return jsonResponse(200, {
            csrfSecret: 'csrf-secret-for-login-page-only',
          })
        }
        return jsonResponse(503, { code: 'unexpected' })
      }),
    )
    const wrapper = await mountSuspended(LoginPage, { route: '/login' })
    wrappers.push(wrapper)
    await settle()

    expect(requestFetchMock).not.toHaveBeenCalled()
    expect(calls.some((call) => call.url === SESSION_GATE_URL)).toBe(false)
    expect(navigateToMock).not.toHaveBeenCalledWith('/login')
    expect(wrapper.text()).toContain('Logowanie')
  })
})

function listBody() {
  return withSecrets({
    data: [],
    meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
  })
}
