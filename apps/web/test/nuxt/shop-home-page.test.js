import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ShopHomePage from '../../app/pages/index.vue'
import {
  MERGE_FAILURE_NOTICE,
  clearMergeFailureNoticeForTests,
  setMergeFailureNotice,
  takeMergeFailureNotice,
} from '../../app/modules/cart/merge-notice-handoff.js'
import { settle } from './admin-page-harness.js'

const PRODUCT = {
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Session',
  description: null,
  price_amount: 12900,
  currency: 'PLN',
  category_id: '33333333-3333-4333-8333-333333333333',
  product_type: 'physical',
  stock_quantity: 3,
}

const cartAdd = vi.hoisted(() => vi.fn())

vi.mock('../../app/composables/use-catalog.js', () => ({
  useCatalog: () => ({
    load: async () => ({
      products: { data: { data: [PRODUCT] } },
      categories: { data: { data: [] } },
    }),
  }),
  readList: (result) => {
    const rows = result?.data?.data
    return Array.isArray(rows) ? rows : []
  },
}))

vi.mock('../../app/composables/use-guest-session.js', () => ({
  useGuestSession: () => ({
    ensure: () => {},
  }),
}))

vi.mock('../../app/composables/use-cart.js', () => ({
  useCart: () => ({
    add: cartAdd,
  }),
}))

vi.mock('../../app/components/shop/cart-count.js', () => ({
  notifyShopCartChanged: () => {},
}))

describe('shop home page merge notice', () => {
  const wrappers = []

  afterEach(() => {
    clearMergeFailureNoticeForTests()
    cartAdd.mockReset()
    for (const wrapper of wrappers.splice(0)) {
      wrapper.unmount()
    }
  })

  it('shows a one-shot merge failure notice after mount', async () => {
    setMergeFailureNotice()
    const wrapper = await mountHome()
    await settle()

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toBe(MERGE_FAILURE_NOTICE)
    expect(takeMergeFailureNotice()).toBeNull()

    wrapper.unmount()
    const index = wrappers.indexOf(wrapper)
    if (index >= 0) {
      wrappers.splice(index, 1)
    }

    const second = await mountHome()
    await settle()
    expect(second.find('[role="alert"]').exists()).toBe(false)
  })

  it('keeps add-to-cart notice working without a merge handoff', async () => {
    cartAdd.mockResolvedValueOnce({})
    const wrapper = await mountHome()
    await settle()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    await wrapper.get('button').trigger('click')
    await settle()

    expect(wrapper.get('[role="alert"]').text()).toBe('Dodano do koszyka.')
  })

  it('lets add-to-cart replace a previous merge notice', async () => {
    setMergeFailureNotice()
    cartAdd.mockResolvedValueOnce({})
    const wrapper = await mountHome()
    await settle()

    expect(wrapper.get('[role="alert"]').text()).toBe(MERGE_FAILURE_NOTICE)

    await wrapper.get('button').trigger('click')
    await settle()

    expect(wrapper.get('[role="alert"]').text()).toBe('Dodano do koszyka.')
  })

  async function mountHome() {
    const wrapper = await mountSuspended(ShopHomePage, {
      route: '/',
    })
    wrappers.push(wrapper)
    return wrapper
  }
})
