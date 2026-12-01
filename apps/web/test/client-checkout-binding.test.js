import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  isCheckoutBindingValue,
  readCheckoutBinding,
} from '../app/modules/checkout/checkout-binding.js'

const valid = `v1.${'F'.repeat(43)}`

describe('client checkout binding helpers', () => {
  it('accepts only v1. plus 43 base64url characters', () => {
    assert.equal(isCheckoutBindingValue(valid), true)
    assert.equal(isCheckoutBindingValue(`v1.${'F'.repeat(42)}`), false)
    assert.equal(isCheckoutBindingValue(`v1.${'F'.repeat(44)}`), false)
    assert.equal(
      isCheckoutBindingValue('v1.+++not-url-safe+++++++++++++xxx'),
      false,
    )
    assert.equal(isCheckoutBindingValue(null), false)
  })

  it('reads binding from meta without inventing values', () => {
    assert.equal(readCheckoutBinding({ checkoutBinding: valid }), valid)
    assert.equal(readCheckoutBinding({}), null)
    assert.equal(readCheckoutBinding({ checkoutBinding: 'v1.bad' }), null)
    assert.equal(readCheckoutBinding(null), null)
  })
})
