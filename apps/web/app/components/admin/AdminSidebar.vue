<script setup>
import { ref } from 'vue'
import { submitAccountLogout } from '../../modules/account-login/bff.js'
import { hasAccountSessionCsrf } from '../../modules/account-login/ensure-session-csrf.js'
import {
  LOGOUT_MESSAGES,
  logoutErrorMessage,
} from '../../modules/account-login/messages.js'

defineProps({
  open: {
    type: Boolean,
    required: true,
  },
})

const route = useRoute()
const later = ['Produkty', 'Kategorie', 'Klienci', 'Ustawienia']
const loggingOut = ref(false)
const logoutError = ref('')

function ordersCurrent() {
  return route.path.startsWith('/admin/orders') ? 'page' : undefined
}

async function logout() {
  if (loggingOut.value) {
    return
  }

  logoutError.value = ''

  if (!hasAccountSessionCsrf()) {
    logoutError.value = logoutErrorMessage(403)
    return
  }

  loggingOut.value = true

  try {
    const result = await submitAccountLogout(window.location.origin)

    if (result.ok) {
      await navigateTo('/login')
      return
    }

    logoutError.value = logoutErrorMessage(result.status)
  } catch {
    logoutError.value = logoutErrorMessage(503)
  } finally {
    loggingOut.value = false
  }
}
</script>

<template>
  <nav
    id="admin-nav"
    class="admin-nav"
    :class="{ 'is-open': open }"
    aria-label="Panel administracyjny"
  >
    <div class="admin-nav__links">
      <NuxtLink to="/admin/orders" :aria-current="ordersCurrent()">
        Zamówienia
      </NuxtLink>
      <button
        v-for="label in later"
        :key="label"
        class="admin-nav__soon"
        type="button"
        disabled
      >
        <span>{{ label }}</span>
        <span>Wkrótce</span>
      </button>
    </div>

    <div class="admin-nav__account">
      <p v-if="logoutError" class="admin-nav__error" role="alert">
        {{ logoutError }}
      </p>
      <button
        class="admin-nav__logout"
        type="button"
        :disabled="loggingOut"
        :aria-busy="loggingOut ? 'true' : undefined"
        @click="logout"
      >
        {{ loggingOut ? LOGOUT_MESSAGES.busy : LOGOUT_MESSAGES.action }}
      </button>
    </div>
  </nav>
</template>

<style scoped>
.admin-nav {
  display: none;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.75rem;
  background: var(--p-content-background, #fff);
}

.admin-nav.is-open {
  position: fixed;
  z-index: 3;
  top: 4.25rem;
  bottom: 0;
  left: 0;
  display: flex;
  width: min(18rem, calc(100% - 2rem));
  border-right: 1px solid var(--p-content-border-color, #d4d4d8);
}

.admin-nav__links {
  display: grid;
  gap: 0.25rem;
  align-content: start;
}

.admin-nav__account {
  margin-top: auto;
  display: grid;
  gap: 0.5rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--p-content-border-color, #d4d4d8);
}

.admin-nav a,
.admin-nav__soon,
.admin-nav__logout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 2.75rem;
  padding: 0 0.75rem;
  color: inherit;
  font: inherit;
  text-align: left;
  text-decoration: none;
  background: transparent;
  border: 0;
  border-radius: 0.5rem;
}

.admin-nav a[aria-current='page'] {
  font-weight: 600;
  background: var(--p-content-hover-background, #f4f4f5);
}

.admin-nav__soon {
  color: #71717a;
  cursor: not-allowed;
}

.admin-nav__logout {
  justify-content: center;
  cursor: pointer;
}

.admin-nav__logout:disabled {
  cursor: wait;
  opacity: 0.7;
}

.admin-nav__error {
  margin: 0;
  color: #b91c1c;
  font-size: 0.875rem;
}

.admin-nav a:focus-visible,
.admin-nav__soon:focus-visible,
.admin-nav__logout:focus-visible {
  outline: 2px solid var(--p-primary-color, #0284c7);
  outline-offset: 2px;
}

@media (min-width: 48rem) {
  .admin-nav,
  .admin-nav.is-open {
    position: static;
    display: flex;
    width: 16rem;
    min-height: calc(100vh - 4.25rem);
    border-right: 1px solid var(--p-content-border-color, #d4d4d8);
  }
}
</style>
