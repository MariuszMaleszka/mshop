const BINDING_VALUE = /^v1\.[A-Za-z0-9_-]{43}$/

/**
 * Client-side format check for Nuxt checkout binding.
 * Does not verify the HMAC; the BFF does that on POST.
 */
export function isCheckoutBindingValue(value) {
  return typeof value === 'string' && BINDING_VALUE.test(value)
}

/**
 * Read a binding from cart meta. Invalid or missing values become null.
 */
export function readCheckoutBinding(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return null
  }

  return isCheckoutBindingValue(meta.checkoutBinding)
    ? meta.checkoutBinding
    : null
}
