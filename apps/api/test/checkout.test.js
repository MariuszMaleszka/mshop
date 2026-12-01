import assert from 'node:assert/strict'
import net from 'node:net'
import { describe, it } from 'node:test'
import {
  createLoginChallengeValue,
  sha256Hex,
} from '../src/account-session/repository.js'
import { VerifyAccountSessionCsrfError } from '../src/account-session/verify-account-session-csrf.js'
import { registerCheckoutRoutes } from '../src/checkout/routes.js'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { HttpError } from '../src/http/errors.js'
import { createLogger } from '../src/http/logger.js'
import { hashGuestSessionId } from '../src/session/guest-session.js'

const config = loadConfig({
  NODE_ENV: 'test',
  WEB_ORIGIN: 'http://localhost:3000',
})
const sessionId = 'ab'.repeat(32)
const sessionHash = hashGuestSessionId(sessionId)
const userId = '11111111-1111-4111-8111-111111111111'
const otherUserId = '22222222-2222-4222-8222-222222222222'
const accountToken = 'account-token'
const cartId = '88888888-8888-4888-8888-888888888888'
const productId = '44444444-4444-4444-8444-444444444444'
const idempotencyKey = 'checkout-key-1'
const ACCOUNT_SESSION_HASH_HEADER = 'x-mshop-account-session-hash'
const accountSessionHash = sha256Hex(createLoginChallengeValue())
const accountCsrfSecret = createLoginChallengeValue()
const accountCsrfHash = sha256Hex(accountCsrfSecret)
const otherAccountSessionHash = sha256Hex(createLoginChallengeValue())
const otherAccountCsrfSecret = createLoginChallengeValue()
const otherAccountCsrfHash = sha256Hex(otherAccountCsrfSecret)
const cashCheckoutBody = {
  id: '99999999-9999-4999-8999-999999999999',
  number: 'ORD-1',
  paymentStatus: 'pending',
  fulfillmentStatus: 'new',
  paymentMethod: 'cash',
  currency: 'PLN',
  totalGrossAmount: '12900',
}

function fakeDatabase(state = {}) {
  const calls = []
  const database = {
    calls,
    transactionOpened: false,
    async query(text, params = []) {
      const sql = text.replace(/\s+/g, ' ').trim()
      calls.push({ sql, params })

      if (
        sql.includes('from public.account_sessions') &&
        sql.includes('id_hash = $1')
      ) {
        const session = state.accountSession

        if (session && params[0] === session.id_hash) {
          return { rows: [session] }
        }

        return { rows: [] }
      }

      if (!sql.startsWith('SELECT') && !sql.startsWith('select')) {
        throw new Error(`Unexpected write: ${sql}`)
      }

      if (sql.includes('shop_profile')) {
        return {
          rows: [{ seller_tax_status: state.seller ?? 'registered' }],
        }
      }

      if (sql.includes('FROM public.carts')) {
        if (state.owner !== undefined && params[0] !== state.owner) {
          return { rows: [] }
        }

        return { rows: state.carts ?? [] }
      }

      if (sql.includes('cart_items')) {
        return { rows: state.items ?? [] }
      }

      throw new Error(`Unexpected SQL: ${sql}`)
    },
    async withTransaction(fn) {
      database.transactionOpened = true
      calls.push({ sql: 'BEGIN', params: [] })

      if (state.checkoutOutcome) {
        return state.checkoutOutcome
      }

      if (typeof fn === 'function') {
        throw new Error('Checkout must not open a transaction')
      }

      throw new Error('Checkout must not open a transaction')
    },
  }

  return database
}

function accountSessionRow({
  id_hash = accountSessionHash,
  user_id = userId,
  csrf_token_hash = accountCsrfHash,
} = {}) {
  return { id_hash, user_id, csrf_token_hash }
}

function accountAuth({
  authorization = `Bearer ${accountToken}`,
  sessionHash: hash = accountSessionHash,
  csrfSecret = accountCsrfSecret,
} = {}) {
  return {
    authorization,
    headers: {
      [ACCOUNT_SESSION_HASH_HEADER]: hash,
      'x-csrf-token': csrfSecret,
    },
  }
}

function appWith(database, { verifySessionCsrf } = {}) {
  const logger = createLogger({
    nodeEnv: 'development',
    write() {},
  })

  return createApp(config, {
    logger,
    database,
    accessTokens: {
      async verifyAccessToken(token) {
        if (token !== accountToken) {
          throw new HttpError({
            status: 401,
            code: 'UNAUTHORIZED',
            message: 'Authentication required',
            logMessage: 'auth.invalid_token',
          })
        }

        return userId
      },
    },
    registerRoutes(router) {
      registerCheckoutRoutes(router, {
        database,
        ...(verifySessionCsrf ? { verifySessionCsrf } : {}),
      })
    },
  })
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        port: address.port,
      })
    })
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }

      resolve()
    })
  })
}

function billing(overrides = {}) {
  return {
    firstName: 'Anna',
    lastName: 'Nowak',
    street: 'Lipowa',
    buildingNumber: '1',
    postalCode: '00-001',
    city: 'Warszawa',
    countryCode: 'PL',
    ...overrides,
  }
}

function validBody(overrides = {}) {
  return {
    email: 'buyer@example.com',
    customerType: 'individual',
    paymentMethod: 'online',
    billing: billing(),
    ...overrides,
  }
}

async function request(database, options = {}) {
  const cookie = options.cookie
  const authorization = options.authorization
  const extraHeaders = options.headers ?? {}
  const body = options.body ?? validBody()
  const idempotency = Object.hasOwn(options, 'idempotency')
    ? options.idempotency
    : idempotencyKey
  const { server, baseUrl } = await listen(
    appWith(database, { verifySessionCsrf: options.verifySessionCsrf }),
  )

  try {
    const headers = { 'content-type': 'application/json', ...extraHeaders }

    if (idempotency !== undefined) {
      headers['idempotency-key'] = idempotency
    }

    if (cookie !== undefined) {
      headers.cookie = cookie
    }

    if (authorization !== undefined) {
      headers.authorization = authorization
    }

    const response = await fetch(`${baseUrl}/api/v1/checkout`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    const payload = await response.json()

    return { status: response.status, payload }
  } finally {
    await close(server)
  }
}

function lookedUpAccountSessions(database) {
  return database.calls.some(
    (call) =>
      call.sql.includes('from public.account_sessions') &&
      call.sql.includes('id_hash = $1'),
  )
}

describe('POST /api/v1/checkout', () => {
  it('rejects a missing Idempotency-Key before reading the database', async () => {
    const database = fakeDatabase()
    const result = await request(database, { idempotency: undefined })

    assert.equal(result.status, 400)
    assert.equal(result.payload.error.code, 'VALIDATION_ERROR')
    assert.equal(result.payload.error.details[0].path, 'Idempotency-Key')
    assert.equal(database.calls.length, 0)
  })

  it('rejects an Idempotency-Key outside the stored format', async () => {
    const database = fakeDatabase()
    const tooLong = await request(database, { idempotency: 'a'.repeat(256) })
    const spaced = await request(database, { idempotency: 'not a key' })

    assert.equal(tooLong.status, 400)
    assert.equal(tooLong.payload.error.code, 'VALIDATION_ERROR')
    assert.equal(spaced.status, 400)
    assert.equal(spaced.payload.error.details[0].path, 'Idempotency-Key')
    assert.equal(database.calls.length, 0)
  })

  it('rejects a body outside the billing snapshot', async () => {
    const database = fakeDatabase()
    const result = await request(database, {
      cookie: `shop_guest_session=${sessionId}`,
      body: { ...validBody(), shippingAddress: { street: 'Inna' } },
    })

    assert.equal(result.status, 400)
    assert.equal(result.payload.error.code, 'VALIDATION_ERROR')
    assert.equal(database.calls.length, 0)
  })

  it('rejects a guest checkout without a session cookie', async () => {
    const database = fakeDatabase()
    const result = await request(database)

    assert.equal(result.status, 401)
    assert.equal(result.payload.error.code, 'UNAUTHORIZED')
    assert.equal(database.calls.length, 0)
  })

  it('rejects an invalid bearer token without opening the guest cart', async () => {
    const database = fakeDatabase({
      owner: sessionHash,
      carts: [{ id: cartId, status: 'active' }],
      items: [{ product_id: productId, is_active: true }],
    })
    const result = await request(database, {
      authorization: 'Bearer wrong-token',
      cookie: `shop_guest_session=${sessionId}`,
    })

    assert.equal(result.status, 401)
    assert.equal(result.payload.error.code, 'UNAUTHORIZED')
    assert.equal(database.calls.length, 0)
    assert.equal(database.transactionOpened, false)
  })

  it('rejects repeated Authorization headers before authentication', async () => {
    const database = fakeDatabase({
      seller: 'registered',
      owner: userId,
      carts: [{ id: cartId, status: 'active' }],
      items: [{ product_id: productId, is_active: true }],
    })
    const { server, port } = await listen(appWith(database))
    const payload = JSON.stringify(validBody())
    const raw = [
      'POST /api/v1/checkout HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Content-Type: application/json',
      `Content-Length: ${Buffer.byteLength(payload)}`,
      `Idempotency-Key: ${idempotencyKey}`,
      `Authorization: Bearer ${accountToken}`,
      'Authorization: Bearer second-token',
      'Connection: close',
      '',
      payload,
    ].join('\r\n')

    try {
      const result = await sendRaw(port, raw)

      assert.equal(result.status, 401)
      assert.equal(result.payload.error.code, 'UNAUTHORIZED')
      assert.equal(database.calls.length, 0)
    } finally {
      await close(server)
    }
  })

  it('rejects an online email above 50 characters before a transaction', async () => {
    const database = fakeDatabase()
    const result = await request(database, {
      cookie: `shop_guest_session=${sessionId}`,
      body: validBody({ email: `${'a'.repeat(39)}@example.com` }),
    })

    assert.equal(result.status, 400)
    assert.equal(result.payload.error.code, 'VALIDATION_ERROR')
    assert.equal(result.payload.error.details[0].path, 'email')
    assert.equal(database.calls.length, 0)
    assert.equal(database.transactionOpened, false)
  })

  it('rejects a malformed guest session', async () => {
    const database = fakeDatabase()
    const result = await request(database, {
      cookie: 'shop_guest_session=short; shop_guest_session=short',
    })

    assert.equal(result.status, 401)
    assert.equal(result.payload.error.code, 'UNAUTHORIZED')
    assert.equal(database.calls.length, 0)
  })
})

describe('POST /api/v1/checkout account session CSRF', () => {
  it('accepts account checkout with bearer, session hash, and CSRF', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth(),
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 201)
    assert.equal(result.payload.data.id, cashCheckoutBody.id)
    assert.equal(database.transactionOpened, true)
    assert.equal(lookedUpAccountSessions(database), true)
  })

  it('rejects account checkout without a session hash', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      authorization: `Bearer ${accountToken}`,
      headers: { 'x-csrf-token': accountCsrfSecret },
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(result.payload.error.code, 'FORBIDDEN')
    assert.equal(database.transactionOpened, false)
    assert.equal(
      JSON.stringify(result.payload).includes(accountSessionHash),
      false,
    )
    assert.equal(
      JSON.stringify(result.payload).includes(accountCsrfSecret),
      false,
    )
  })

  it('rejects account checkout with an unknown session hash', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth({ sessionHash: otherAccountSessionHash }),
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(result.payload.error.code, 'FORBIDDEN')
    assert.equal(database.transactionOpened, false)
  })

  it('rejects account checkout without a CSRF token', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      authorization: `Bearer ${accountToken}`,
      headers: {
        [ACCOUNT_SESSION_HASH_HEADER]: accountSessionHash,
      },
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(result.payload.error.code, 'FORBIDDEN')
    assert.equal(database.transactionOpened, false)
  })

  it('rejects account checkout with a wrong CSRF token', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth({ csrfSecret: otherAccountCsrfSecret }),
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(result.payload.error.code, 'FORBIDDEN')
    assert.equal(database.transactionOpened, false)
  })

  it('rejects a session hash of another session belonging to the same user', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow({
        id_hash: otherAccountSessionHash,
        user_id: userId,
        csrf_token_hash: otherAccountCsrfHash,
      }),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth({
        sessionHash: otherAccountSessionHash,
        csrfSecret: accountCsrfSecret,
      }),
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(result.payload.error.code, 'FORBIDDEN')
    assert.equal(database.transactionOpened, false)
  })

  it('rejects a session hash belonging to another user', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow({
        id_hash: otherAccountSessionHash,
        user_id: otherUserId,
        csrf_token_hash: otherAccountCsrfHash,
      }),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth({
        sessionHash: otherAccountSessionHash,
        csrfSecret: otherAccountCsrfSecret,
      }),
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(result.payload.error.code, 'FORBIDDEN')
    assert.equal(database.transactionOpened, false)
  })

  it('returns 503 when CSRF verification is unavailable', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth(),
      body: validBody({ paymentMethod: 'cash' }),
      async verifySessionCsrf() {
        throw new VerifyAccountSessionCsrfError('unavailable')
      },
    })

    assert.equal(result.status, 503)
    assert.equal(result.payload.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(database.transactionOpened, false)
    assert.equal(lookedUpAccountSessions(database), false)
  })

  it('keeps 401 for an invalid bearer before CSRF lookup', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      ...accountAuth({ authorization: 'Bearer wrong-token' }),
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 401)
    assert.equal(result.payload.error.code, 'UNAUTHORIZED')
    assert.equal(database.transactionOpened, false)
    assert.equal(database.calls.length, 0)
  })

  it('allows guest checkout without session hash or CSRF', async () => {
    let csrfCalled = false
    const database = fakeDatabase({
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      cookie: `shop_guest_session=${sessionId}`,
      body: validBody({ paymentMethod: 'cash' }),
      async verifySessionCsrf() {
        csrfCalled = true
        return { ok: true }
      },
    })

    assert.equal(result.status, 201)
    assert.equal(result.payload.data.id, cashCheckoutBody.id)
    assert.equal(csrfCalled, false)
    assert.equal(lookedUpAccountSessions(database), false)
    assert.equal(database.transactionOpened, true)
  })

  it('does not look up account_sessions for guest checkout', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      cookie: `shop_guest_session=${sessionId}`,
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 201)
    assert.equal(lookedUpAccountSessions(database), false)
  })

  it('does not open a checkout transaction after CSRF rejection', async () => {
    const database = fakeDatabase({
      accountSession: accountSessionRow(),
      checkoutOutcome: {
        status: 201,
        body: { data: cashCheckoutBody },
        online: false,
      },
    })
    const result = await request(database, {
      authorization: `Bearer ${accountToken}`,
      headers: {
        [ACCOUNT_SESSION_HASH_HEADER]: accountSessionHash,
      },
      body: validBody({ paymentMethod: 'cash' }),
    })

    assert.equal(result.status, 403)
    assert.equal(database.transactionOpened, false)
    assert.equal(
      database.calls.some((call) => call.sql === 'BEGIN'),
      false,
    )
  })
})

function sendRaw(port, raw) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(raw)
    })
    const chunks = []

    socket.on('data', (chunk) => {
      chunks.push(chunk)
    })
    socket.on('error', reject)
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const status = Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1])
      const body = text.slice(text.indexOf('\r\n\r\n') + 4)
      resolve({ status, payload: JSON.parse(body) })
    })
  })
}
