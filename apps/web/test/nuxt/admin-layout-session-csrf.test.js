import { randomBytes } from 'node:crypto'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AdminLayout from '../../app/layouts/admin.vue'
import ShopLayout from '../../app/layouts/shop.vue'
import {
  clearAllCsrfMemory,
  readSessionCsrf,
  rememberSessionCsrf,
} from '../../app/modules/account-login/csrf-memory.js'
import { resetAccountSessionCsrfEnsureForTests } from '../../app/modules/account-login/ensure-session-csrf.js'
import { assertNoSecrets, settle, withSecrets } from './admin-page-harness.js'

const CSRF_URL = 'http://localhost:3000/api/v1/auth/session/csrf'
const CSRF_SECRET = randomBytes(32).toString('base64url')
const NEXT_CSRF = randomBytes(32).toString('base64url')
const SESSION_COOKIE = `mshop_session=${randomBytes(16).toString('hex')}`

describe('admin layout session csrf', () => {
  const wrappers = []

  afterEach(() => {
    vi.unstubAllGlobals()
    clearAllCsrfMemory()
    resetAccountSessionCsrfEnsureForTests()
    document.cookie = 'mshop_session=; Max-Age=0; path=/'
    for (const wrapper of wrappers.splice(0)) {
      wrapper.unmount()
    }
  })

  it('bootstraps session CSRF once after client mount', async () => {
    document.cookie = SESSION_COOKIE
    const pending = installSessionCsrfFetch([
      {
        url: CSRF_URL,
        response: jsonResponse(200, { csrfSecret: CSRF_SECRET }),
      },
    ])
    const wrapper = await mountAdminLayout(wrappers)
    await settle()

    expect(pending.calls).toHaveLength(1)
    expect(pending.calls[0].url).toBe(CSRF_URL)
    expect(pending.calls[0].init.method).toBe('POST')
    expect(readSessionCsrf()).toBe(CSRF_SECRET)
    expect(document.cookie).toContain('mshop_session=')
    expect(wrapper.vm.$.setupState.sessionCsrfStatus).toBe('ready')
    assertNoSecrets(wrapper)
    expect(wrapper.html()).not.toContain(CSRF_SECRET)
  })

  it('does not rotate again when navigating within the account area', async () => {
    rememberSessionCsrf(CSRF_SECRET)
    document.cookie = SESSION_COOKIE
    const pending = installSessionCsrfFetch([
      {
        url: CSRF_URL,
        response: jsonResponse(200, { csrfSecret: NEXT_CSRF }),
      },
    ])
    const wrapper = await mountAdminLayout(wrappers)
    await settle()

    expect(pending.calls).toHaveLength(0)
    expect(readSessionCsrf()).toBe(CSRF_SECRET)

    await wrapper.vm.$.setupState.bootstrapSessionCsrf()
    await settle()

    expect(pending.calls).toHaveLength(0)
    expect(readSessionCsrf()).toBe(CSRF_SECRET)
  })

  it('single-flights parallel layout bootstrap calls', async () => {
    document.cookie = SESSION_COOKIE
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const calls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push({ url: String(url), init })
        await gate
        return jsonResponse(200, { csrfSecret: CSRF_SECRET })
      }),
    )

    const [a, b] = await Promise.all([
      mountAdminLayout(wrappers),
      mountAdminLayout(wrappers),
    ])
    expect(a.exists()).toBe(true)
    expect(b.exists()).toBe(true)
    release()
    await settle()

    expect(calls.filter((call) => call.url === CSRF_URL)).toHaveLength(1)
    expect(readSessionCsrf()).toBe(CSRF_SECRET)
  })

  it('keeps the session cookie and exposes bootstrap failure without logout', async () => {
    document.cookie = SESSION_COOKIE
    const pending = installSessionCsrfFetch([
      {
        url: CSRF_URL,
        response: jsonResponse(
          503,
          withSecrets({ code: 'unavailable', message: 'down' }),
        ),
      },
    ])
    const wrapper = await mountAdminLayout(wrappers)
    await settle()

    expect(pending.calls).toHaveLength(1)
    expect(
      pending.calls.some((call) => call.url.includes('/auth/logout')),
    ).toBe(false)
    expect(document.cookie).toContain('mshop_session=')
    expect(readSessionCsrf()).toBeNull()
    expect(wrapper.vm.$.setupState.sessionCsrfStatus).toBe('error')
    expect(wrapper.vm.$.setupState.sessionCsrfError?.status).toBe(503)
    assertNoSecrets(wrapper)
  })

  it('still loads account BFF reads when CSRF bootstrap failed', async () => {
    document.cookie = SESSION_COOKIE
    const ordersUrl =
      'http://localhost:3000/api/v1/admin/orders?page=1&limit=20&sortBy=createdAt&sortOrder=desc'
    const pending = installSessionCsrfFetch([
      {
        url: CSRF_URL,
        response: jsonResponse(401, { code: 'invalid_session' }),
      },
      {
        url: ordersUrl,
        response: jsonResponse(200, {
          items: [],
          page: 1,
          limit: 20,
          total: 0,
        }),
      },
    ])
    const wrapper = await mountAdminLayout(wrappers)
    await settle()

    expect(wrapper.vm.$.setupState.sessionCsrfStatus).toBe('error')

    const readResult = await fetch(ordersUrl, {
      method: 'GET',
      credentials: 'include',
    })
    expect(readResult.status).toBe(200)
    expect(pending.calls.map((call) => call.url)).toEqual([CSRF_URL, ordersUrl])
    expect(document.cookie).toContain('mshop_session=')
  })

  it('does not bootstrap session CSRF from the public shop layout', async () => {
    const pending = installSessionCsrfFetch([
      {
        url: CSRF_URL,
        response: jsonResponse(200, { csrfSecret: CSRF_SECRET }),
      },
    ])
    const wrapper = await mountSuspended(ShopLayout, {
      slots: {
        default: () => 'public',
      },
    })
    wrappers.push(wrapper)
    await settle()

    expect(pending.calls.filter((call) => call.url === CSRF_URL)).toHaveLength(
      0,
    )
    expect(readSessionCsrf()).toBeNull()
    expect(wrapper.text()).toContain('public')
  })
})

function mountAdminLayout(wrappers) {
  return mountSuspended(AdminLayout, {
    slots: {
      default: () => 'account-area',
    },
  }).then((wrapper) => {
    wrappers.push(wrapper)
    return wrapper
  })
}

function installSessionCsrfFetch(queue) {
  const calls = []
  const remaining = [...queue]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const href = String(url)
      calls.push({ url: href, init })
      const next = remaining.find((entry) => entry.url === href)
      if (!next) {
        return jsonResponse(200, {})
      }
      remaining.splice(remaining.indexOf(next), 1)
      return next.response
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
