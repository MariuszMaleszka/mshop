import { randomBytes } from 'node:crypto'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AdminSidebar from '../../app/components/admin/AdminSidebar.vue'
import {
  clearAllCsrfMemory,
  rememberSessionCsrf,
} from '../../app/modules/account-login/csrf-memory.js'
import { LOGOUT_MESSAGES } from '../../app/modules/account-login/messages.js'
import { assertNoSecrets, settle } from './admin-page-harness.js'

const LOGOUT_URL = 'http://localhost:3000/api/v1/auth/logout'
const CSRF_SECRET = randomBytes(32).toString('base64url')

const navigateToMock = mockNuxtImport('navigateTo', () =>
  vi.fn(() => Promise.resolve()),
)

describe('admin sidebar logout', () => {
  const wrappers = []

  afterEach(() => {
    vi.unstubAllGlobals()
    clearAllCsrfMemory()
    navigateToMock.mockClear()
    for (const wrapper of wrappers.splice(0)) {
      wrapper.unmount()
    }
  })

  it('calls logout through the BFF and redirects to login on success', async () => {
    rememberSessionCsrf(CSRF_SECRET)
    const pending = installLogoutFetch([
      {
        url: LOGOUT_URL,
        response: jsonResponse(200, { code: 'logged_out' }),
      },
    ])
    const wrapper = await mountSidebar()
    await wrapper.get('.admin-nav__logout').trigger('click')
    await settle()

    expect(pending.calls).toHaveLength(1)
    expect(pending.calls[0].url).toBe(LOGOUT_URL)
    expect(pending.calls[0].init.method).toBe('POST')
    expect(csrfHeader(pending.calls[0])).toBe(CSRF_SECRET)
    expect(navigateToMock).toHaveBeenCalledWith('/login')
    expect(wrapper.text()).not.toContain(LOGOUT_MESSAGES.unavailable)
    assertNoSecrets(wrapper)
    expect(wrapper.html()).not.toContain(CSRF_SECRET)
  })

  it('disables the button while logout is in flight and ignores extra clicks', async () => {
    rememberSessionCsrf(CSRF_SECRET)
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const pending = installLogoutFetch([
      {
        url: LOGOUT_URL,
        defer: gate,
        response: jsonResponse(200, { code: 'logged_out' }),
      },
    ])
    const wrapper = await mountSidebar()
    const button = wrapper.get('.admin-nav__logout')

    await button.trigger('click')
    await flushPromises()

    expect(button.attributes('disabled')).toBeDefined()
    expect(button.text()).toBe(LOGOUT_MESSAGES.busy)
    expect(button.attributes('aria-busy')).toBe('true')

    await button.trigger('click')
    await button.trigger('click')
    release()
    await settle()

    expect(pending.calls).toHaveLength(1)
    expect(navigateToMock).toHaveBeenCalledWith('/login')
  })

  it('keeps the user on the page after a 403 response', async () => {
    rememberSessionCsrf(CSRF_SECRET)
    const pending = installLogoutFetch([
      {
        url: LOGOUT_URL,
        response: jsonResponse(403, { code: 'forbidden' }),
      },
    ])
    const wrapper = await mountSidebar()
    await wrapper.get('.admin-nav__logout').trigger('click')
    await settle()

    expect(pending.calls).toHaveLength(1)
    expect(navigateToMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(LOGOUT_MESSAGES.forbidden)
    expect(
      wrapper.get('.admin-nav__logout').attributes('disabled'),
    ).toBeUndefined()
    expect(wrapper.get('.admin-nav__logout').text()).toBe(
      LOGOUT_MESSAGES.action,
    )
    assertNoSecrets(wrapper)
  })

  it('keeps the user on the page after a 503 response', async () => {
    rememberSessionCsrf(CSRF_SECRET)
    const pending = installLogoutFetch([
      {
        url: LOGOUT_URL,
        response: jsonResponse(503, { code: 'unavailable' }),
      },
    ])
    const wrapper = await mountSidebar()
    await wrapper.get('.admin-nav__logout').trigger('click')
    await settle()

    expect(pending.calls).toHaveLength(1)
    expect(navigateToMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(LOGOUT_MESSAGES.unavailable)
    expect(
      wrapper.get('.admin-nav__logout').attributes('disabled'),
    ).toBeUndefined()
    expect(wrapper.get('.admin-nav__logout').text()).toBe(
      LOGOUT_MESSAGES.action,
    )
  })

  it('does not send a logout request without a CSRF secret', async () => {
    clearAllCsrfMemory()
    const pending = installLogoutFetch([
      {
        url: LOGOUT_URL,
        response: jsonResponse(200, { code: 'logged_out' }),
      },
    ])
    const wrapper = await mountSidebar()
    await wrapper.get('.admin-nav__logout').trigger('click')
    await settle()

    expect(pending.calls).toHaveLength(0)
    expect(navigateToMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(LOGOUT_MESSAGES.forbidden)
    expect(
      wrapper.get('.admin-nav__logout').attributes('disabled'),
    ).toBeUndefined()
  })

  async function mountSidebar() {
    const wrapper = await mountSuspended(AdminSidebar, {
      props: { open: true },
      route: '/admin/orders',
    })
    wrappers.push(wrapper)
    return wrapper
  }
})

function installLogoutFetch(steps) {
  const calls = []
  let index = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const current = steps[Math.min(index, steps.length - 1)]
      index += 1
      calls.push({ url: String(url), init })
      if (current.defer) {
        await current.defer
      }
      return current.response
    }),
  )
  return { calls }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
    },
  }
}

function csrfHeader(call) {
  const headers = call.init?.headers
  if (headers && typeof headers.get === 'function') {
    return headers.get('x-csrf-token')
  }
  return null
}
