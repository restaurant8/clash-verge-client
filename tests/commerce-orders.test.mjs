import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import {
  getTradeNo,
  getUsablePayments,
  orderAmount,
} from '../src/services/xboard/order.ts'

// Resolve the single bundler-style import when running the original TS under Node 24.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/order-tracker.ts') &&
      specifier === './order'
    ) {
      return nextResolve('./order.ts', context)
    }
    return nextResolve(specifier, context)
  },
})
const { createOrderTracker } = await import(
  '../src/services/xboard/order-tracker.ts'
)
hooks.deregister()

const payload = { plan_id: 2, period: 'month_price' }
const pending = { status: 0, trade_no: 'A', total_amount: 500 }
const unreachable = async () => {
  throw new Error('timeout')
}

function fixture(t, overrides = {}) {
  const events = []
  const calls = (key) =>
    events.filter(([name]) => name === key).map(([, ...args]) => args)
  const services = {
    list: async () => [],
    save: async () => pending.trade_no,
    detail: async () => pending,
    checkout: async () => ({ type: 2, data: 'https://example.invalid/pay' }),
    check: async () => 0,
    refreshAccount: async () => true,
    refreshOrders: async () => {},
    open: async () => true,
    remember: () => {},
    ...overrides,
  }
  const tracker = createOrderTracker(
    Object.fromEntries(
      Object.entries(services).map(([key, call]) => [
        key,
        (...args) => {
          events.push([key, ...args])
          return call(...args)
        },
      ]),
    ),
  )
  const stop = tracker.start()
  t.after(stop)
  return { calls, events, tracker, stop, snapshot: tracker.getSnapshot }
}

test('explicit payment flags, unknown channels and omitted flags', () => {
  const enabled = [
    { id: 1 },
    { id: 2, status: '1' },
    { id: 3, enable: true },
    { id: 4, is_enabled: ' TRUE ' },
    { id: 5, enabled: 1 },
  ]
  const unavailable = [
    0,
    '0',
    'false',
    false,
    null,
    'disabled',
    'unknown',
    7,
  ].map((enable) => ({ id: 6, enable }))
  assert.deepEqual(
    getUsablePayments([
      ...unavailable,
      ...enabled,
      { id: 7, enable: true, available: '0' },
      { name: 'missing id' },
    ]),
    enabled,
  )
})

test('explicit zero is distinct from missing, invalid or negative minor units', () => {
  for (const value of [
    undefined,
    null,
    false,
    '',
    ' ',
    '0x0',
    -1,
    'bad',
    {},
    NaN,
    Infinity,
  ]) {
    assert.equal(orderAmount(value), undefined)
  }
  for (const value of [0, '0', '0.00']) assert.equal(orderAmount(value), 0)
  assert.equal(orderAmount('500'), 500)
  assert.equal(getTradeNo({ data: { trade_no: ' Q1 ' } }), 'Q1')
  assert.equal(getTradeNo({ trade_no: {} }), '')
})

test('lost save response is reconciled before any retry, including restart', async (t) => {
  let rows = []
  const api = {
    save: async () => {
      rows = [pending]
      return unreachable()
    },
    list: async () => rows,
  }
  const { tracker, calls, events, snapshot } = fixture(t, api)
  await tracker.purchase(payload, '1')
  assert.deepEqual(
    events
      .filter(([name]) => ['save', 'list', 'check'].includes(name))
      .map(([name]) => name),
    ['list', 'save', 'list', 'check'],
  )
  assert.equal(snapshot().tradeNo, 'A')
  await tracker.purchase(payload, '1')
  assert.equal(calls('save').length, 1)
  assert.equal(calls('checkout').length, 0)
  const next = fixture(t, api)
  await next.tracker.purchase(payload, '1')
  assert.equal(next.calls('save').length, 0)
  assert.equal(next.snapshot().retry, 'check')
})

test('an unreadable list blocks save and permits a read-only retry', async (t) => {
  for (const list of [
    unreachable,
    async () => ({}),
    async () => [{ status: 0 }],
  ]) {
    const { tracker, calls, snapshot } = fixture(t, { list })
    await tracker.purchase(payload, '1')
    assert.equal(snapshot().retry, 'list')
    await tracker.retry()
    assert.equal(calls('list').length, 2)
    assert.equal(calls('save').length, 0)
  }
})

test('server zero needs no method, only the check endpoint can confirm activation', async (t) => {
  const { tracker, calls, snapshot } = fixture(t, {
    detail: async () => ({ ...pending, total_amount: '0' }),
    checkout: async () => ({ type: -1, data: true }),
  })
  await tracker.purchase(payload, '1')
  assert.deepEqual(calls('checkout'), [[{ trade_no: 'A' }]])
  assert.equal(calls('refreshAccount').length, 0)
  assert.equal(snapshot().retry, 'check')
})

test('missing payment method never blocks a server discount, no blind checkout on missing or positive amount', async (t) => {
  for (const amount of [undefined, 500, 0]) {
    const { tracker, calls } = fixture(t, {
      detail: async () => ({ total_amount: amount }),
    })
    await tracker.purchase(payload, '')
    assert.equal(calls('save').length, 1)
    assert.equal(calls('checkout').length, amount === 0 ? 1 : 0)
    assert.equal(calls('check').length, 1)
  }
})

test('continue requires a fresh pending state even after the user confirms', async (t) => {
  for (const status of [1, 2, 3, 4, null, 'bad']) {
    const { tracker, calls } = fixture(t, { check: async () => status })
    await tracker.continuePayment('A', '1')
    assert.equal(calls('checkout').length, 0)
    assert.equal(calls('refreshAccount').length, status === 3 ? 1 : 0)
  }
})

test('checkout timeout, refused redirect or rejected response always recheck, never automatically repost', async (t) => {
  for (const override of [
    { checkout: unreachable },
    { open: async () => false },
    { checkout: async () => ({ type: -1, data: false }) },
  ]) {
    const { tracker, calls, snapshot } = fixture(t, override)
    await tracker.continuePayment('A', '1')
    assert.equal(calls('check').length, 2)
    assert.equal(snapshot().retry, 'check')
    await tracker.retry()
    await tracker.resume()
    assert.equal(calls('check').length, 4)
    assert.equal(calls('checkout').length, 1)
  }
})

test('terminal refresh failures retry account sync only, then ignore focus', async (t) => {
  let refreshed = false
  const statuses = [0, 0, 3]
  const { tracker, calls, snapshot } = fixture(t, {
    check: async () => statuses.shift(),
    refreshAccount: async () => refreshed,
  })
  await tracker.continuePayment('A', '1')
  await tracker.resume()
  assert.equal(snapshot().retry, 'sync')
  assert.equal(snapshot().severity, 'warning')
  assert.match(snapshot().message, /同步失败/)
  refreshed = true
  await tracker.retry()
  await tracker.resume()
  assert.equal(snapshot().severity, 'success')
  assert.equal(calls('refreshAccount').length, 2)
  assert.equal(calls('checkout').length, 1)
  assert.equal(calls('check').length, 3)
})

test('simultaneous commands are serialized, disposing a session prevents stale link opening and account sync', async (t) => {
  const checkout = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { tracker, calls, stop } = fixture(t, {
    checkout: async () => {
      started.resolve()
      return checkout.promise
    },
  })
  const first = tracker.continuePayment('A', '1')
  await started.promise
  await tracker.continuePayment('A', '1')
  await tracker.purchase(payload, '1')
  stop()
  checkout.resolve({ type: 2, data: 'https://example.invalid/pay' })
  await first
  await tracker.restore()
  assert.equal(calls('open').length, 0)
  assert.equal(calls('checkout').length, 1)
  assert.equal(calls('save').length, 0)
  assert.equal(calls('refreshAccount').length, 0)
  assert.equal(calls('check').length, 1)
  assert.equal(calls('list').length, 0)
})

test('late completion is ignored after session change', async (t) => {
  const check = Promise.withResolvers()
  const { tracker, calls, stop } = fixture(t, { check: () => check.promise })
  const task = tracker.continuePayment('A', '1')
  stop()
  check.resolve(3)
  await task
  assert.equal(calls('refreshAccount').length, 0)
  assert.equal(calls('refreshOrders').length, 0)
})

test('a recovered list cannot silently drop an order completed while offline', async (t) => {
  let online = false
  const { tracker, snapshot, calls } = fixture(t, {
    check: async () => (online ? 3 : unreachable()),
    list: async () => [{ ...pending, status: 3 }],
  })
  await tracker.continuePayment('A', '1')
  await tracker.retry()
  await tracker.retry()
  assert.equal(snapshot().retry, 'list')
  online = true
  await tracker.resume()
  assert.equal(calls('refreshAccount').length, 1)
  assert.equal(calls('checkout').length, 0)
})

test('no checkout is sent for a new order already being provisioned', async (t) => {
  const { tracker, calls } = fixture(t, {
    detail: async () => ({ ...pending, status: 1 }),
    check: async () => 1,
  })
  await tracker.purchase(payload, '1')
  assert.equal(calls('checkout').length, 0)
  assert.equal(calls('check').length, 1)
})
