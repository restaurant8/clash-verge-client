// Node 24. Both fetch paths and the native credential store are in memory.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, afterEach, beforeEach, test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'

const stub = (source) => ({
  shortCircuit: true,
  url: `data:text/javascript,${encodeURIComponent(source)}`,
})
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@tauri-apps/plugin-http') {
      return stub(
        'export const fetch = (...args) => window.nativeFetch(...args)',
      )
    }
    if (name === '@tauri-apps/api/core') {
      return stub(
        'export const invoke = (...args) => window.__TAURI_INTERNALS__.invoke(...args)',
      )
    }
    if (['@/utils/tauri', './api-domain-health', './http'].includes(name)) {
      const path =
        name === '@/utils/tauri' ? 'utils/tauri' : `services/xboard/${name}`
      return {
        shortCircuit: true,
        url: new URL(`../src/${path}.ts`, import.meta.url).href,
      }
    }
    return next(name, context)
  },
})

const originalFetch = globalThis.fetch
let respond, requests, storage, vault, events
const request = async (url, options) => {
  const route = new URL(url)
  requests.push({ origin: route.origin, path: route.pathname, ...options })
  return respond(route, options)
}
globalThis.fetch = request
after(() => {
  globalThis.fetch = originalFetch
})

const { XBOARD_AUTH_EXPIRED_EVENT, XboardApiClient, isXboardAuthExpiredError } =
  await import('../src/services/xboard/api.ts')
const { xboardFetch } = await import('../src/services/xboard/http.ts')
const { getCachedXboardConfig, parseDomainList, resolveXboardRemoteConfig } =
  await import('../src/services/xboard/remote-config.ts')
const { clearXboardSession, readXboardSession, saveXboardSession } =
  await import('../src/services/xboard/session.ts')
hooks.deregister()

const primary = 'https://one.invalid'
const backup = 'https://two.invalid'
const session = {
  authData: 'test-auth-A',
  subscribeToken: 'test-subscription-A',
  email: 'demo@example.invalid',
  loggedInAt: 1,
}
const nextSession = {
  authData: 'test-auth-B',
  subscribeToken: 'test-subscription-B',
  loggedInAt: 2,
}
const nativeInvoke = async (command, { operation }) => {
  assert.equal(command, 'desktop_session')
  if (operation === 'read') return vault
  if (operation === 'clear') vault = null
  else vault = operation.save
}
const success = (data) => Response.json({ status: 'success', data })
const client = (epoch = 11) =>
  new XboardApiClient(primary, 'test', [primary, backup], [], epoch)

beforeEach(() => {
  requests = []
  events = []
  respond = () => {
    throw Error('Unexpected request')
  }
  storage = new Map()
  vault = null
  globalThis.OS_PLATFORM = 'darwin'
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    nativeFetch: request,
    __TAURI_INTERNALS__: { invoke: nativeInvoke },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  })
  window.addEventListener(XBOARD_AUTH_EXPIRED_EVENT, (event) =>
    events.push(event.detail),
  )
})
afterEach(async () => {
  await flush()
  delete globalThis.window
  delete globalThis.OS_PLATFORM
})

const assertNoSecrets = () => {
  assert.equal(storage.has('xboard.session.v1'), false)
  assert.doesNotMatch(
    JSON.stringify([...storage]),
    /test-auth|test-subscription|demo@example/,
  )
}
for (const platform of ['darwin', 'win32']) {
  test(`legacy session migrates into the native store only on ${platform}`, async () => {
    globalThis.OS_PLATFORM = platform
    storage.set('xboard.session.v1', JSON.stringify(session))
    assert.deepEqual(await readXboardSession(), session)
    assertNoSecrets()
    assert.deepEqual(await readXboardSession(), session)
    assert.deepEqual(JSON.parse(vault).session, session)
    const old = vault
    saveXboardSession(nextSession)
    assert.deepEqual(await readXboardSession(), nextSession)
    assertNoSecrets()
    vault = old
    assert.equal(await readXboardSession(), null)
    clearXboardSession()
    await flush()
    assert.equal(vault, null)
  })
}

test('logout invalidates an outstanding read even if native deletion fails', async (t) => {
  t.mock.method(console, 'warn', () => {})
  saveXboardSession(session)
  await flush()
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  window.__TAURI_INTERNALS__.invoke = async (_, { operation }) => {
    if (operation === 'clear') throw Error('locked')
    const previous = vault
    entered.resolve()
    await release.promise
    return previous
  }
  const read = readXboardSession()
  await entered.promise
  clearXboardSession()
  release.resolve()
  assert.equal(await read, null)
  assert.equal(await readXboardSession(), null)
  assertNoSecrets()
})

test('a pending native save finishes before logout and a new login', async () => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  const operations = []
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    operations.push(args.operation.save ? 'save' : args.operation)
    if (operations.length === 1) {
      entered.resolve()
      await release.promise
    }
    return nativeInvoke(command, args)
  }
  saveXboardSession(session)
  await entered.promise
  clearXboardSession()
  saveXboardSession(nextSession)
  release.resolve()
  assert.deepEqual(await readXboardSession(), nextSession)
  assert.deepEqual(operations, ['save', 'clear', 'save', 'read'])
  assertNoSecrets()
})

test('locked or unavailable native storage never falls back to plaintext', async (t) => {
  t.mock.method(console, 'warn', () => {})
  window.__TAURI_INTERNALS__.invoke = async () => {
    throw Error('locked')
  }
  saveXboardSession(session)
  assert.equal(await readXboardSession(), null)
  assertNoSecrets()
  delete window.__TAURI_INTERNALS__
  saveXboardSession(nextSession)
  assert.equal(await readXboardSession(), null)
  assertNoSecrets()
})

test('a recovered read pins subsequent writes to the healthy origin', async () => {
  const api = client()
  respond = ({ origin }) => {
    if (origin === primary) throw Error('offline')
    return success(['ok'])
  }
  assert.deepEqual(await api.orders(session.authData), ['ok'])
  assert.equal(api.baseUrl, backup)
  await api.saveOrder(session.authData, { plan_id: 1 })
  const writes = requests.filter((item) => item.method === 'POST')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].origin, backup)
})

test('blocked CDN and invalid JSON fall through to a healthy origin', async () => {
  const cdn = 'https://cdn.invalid'
  const api = new XboardApiClient(primary, 'test', [backup], [cdn])
  respond = ({ origin }) => {
    if (origin === cdn) return new Response('blocked', { status: 403 })
    if (origin === primary) return new Response('<html>unavailable</html>')
    return success(['ok'])
  }
  assert.deepEqual(await api.orders(session.authData), ['ok'])
  assert.equal(api.baseUrl, backup)
  assert.deepEqual(events, [])
  await api.orders(session.authData)
  assert.equal(requests.filter((item) => item.origin === cdn).length, 1)
})

test('login, reset, invitations, checkout and other writes never race or replay', async () => {
  const api = client()
  const auth = session.authData
  const actions = [
    ['POST', '/auth/login', () => api.login(session.email, 'test-only')],
    ['POST', '/auth/register', () => api.register({ email: session.email })],
    ['GET', '/resetSecurity', () => api.resetSecurity(auth)],
    ['GET', '/invite/save', () => api.createInvite(auth)],
    ['POST', '/order/save', () => api.saveOrder(auth, { plan_id: 1 })],
    [
      'POST',
      '/order/checkout',
      () => api.checkoutOrder(auth, { trade_no: 'test' }),
    ],
    ['POST', '/order/cancel', () => api.cancelOrder(auth, 'test')],
  ]
  for (const [method, path, action] of actions) {
    for (const fail of [false, true]) {
      requests = []
      respond = () => {
        if (fail) throw Error('request failed')
        return success(true)
      }
      if (fail) await assert.rejects(action)
      else await action()
      assert.equal(requests.length, 1, path)
      const [sent] = requests
      assert.equal(sent.method, method)
      assert.ok(sent.path.endsWith(path))
      if (path === '/auth/login') {
        assert.equal(sent.headers.Authorization, undefined)
        assert.equal(JSON.parse(sent.body).email, session.email)
      }
    }
  }
})

test('auth failures carry only their login epoch and never duplicate Bearer', async () => {
  const api = new XboardApiClient(primary, 'test', [], [], 42)
  const auth = `Bearer ${session.authData}`
  for (const [status, body] of [
    [401, { message: 'unauthorized' }],
    [403, { message: '请先登录' }],
    [200, { data: false }],
    [200, { status: 'success', data: { is_login: false } }],
  ]) {
    respond = () => Response.json(body, { status })
    await assert.rejects(() => api.checkLogin(auth), isXboardAuthExpiredError)
    assert.equal(requests.at(-1).headers.Authorization, auth)
    assert.equal(events.length, 1)
    const [event] = events.splice(0)
    assert.equal(event.sessionEpoch, 42)
    assert.equal(event.status, status === 200 ? undefined : status)
    assert.doesNotMatch(JSON.stringify(event), /test-auth|Bearer/)
  }
})

test('explicit auth expiry on a CDN is not retried as a blocked mirror', async () => {
  const cdn = 'https://auth-cdn.invalid'
  const api = new XboardApiClient(primary, 'test', [backup], [cdn], 27)
  respond = () => Response.json({ message: '未登录' }, { status: 403 })
  await assert.rejects(
    () => api.checkLogin(session.authData),
    isXboardAuthExpiredError,
  )
  assert.deepEqual(
    requests.map((item) => item.origin),
    [cdn],
  )
  assert.deepEqual(
    events.map((event) => event.sessionEpoch),
    [27],
  )
})

test('site mismatch, login rejection and ordinary API errors do not expire an account', async () => {
  const api = client()
  respond = () => Response.json({ message: '站点不匹配' }, { status: 403 })
  await assert.rejects(() => api.checkLogin(session.authData), /站点不匹配/)
  respond = () => Response.json({ message: 'unauthorized' }, { status: 401 })
  await assert.rejects(() => api.login(session.email, 'test-only'))
  respond = () => Response.json({ status: 'fail' })
  await assert.rejects(() => api.orders(session.authData))
  assert.deepEqual(events, [])
})

test('domain lists flatten, deduplicate and accept only HTTPS origins', () => {
  assert.deepEqual(
    parseDomainList([
      'one.invalid;two.invalid',
      [
        `${primary}/`,
        null,
        'http://legacy.invalid',
        'https://user@bad.invalid',
      ],
      'https://path.invalid/x',
      'https://one.invalid,https://two.invalid',
      'https://query.invalid/?token=demo',
    ]),
    [primary, backup],
  )
  assert.throws(
    () => new XboardApiClient('http://plain.invalid', 'test'),
    /HTTPS/,
  )
})

test('remote refresh and cache reads drop removed domains and stale selections', async () => {
  const refresh = () => resolveXboardRemoteConfig({ force: true })
  respond = () =>
    new Response('api_domains=prior.invalid\ndomains-api=old-cdn.invalid')
  const old = await refresh()
  assert.ok(old.apiRequestDomains.includes('https://old-cdn.invalid'))
  respond = () =>
    new Response(
      'api_domains=one.invalid;http://plain.invalid\ndomains-api=new-cdn.invalid\nbackup_api_domains=two.invalid',
    )
  const current = await refresh()
  assert.equal(current.activeApiDomain, primary)
  assert.ok(current.apiDomains.includes(backup))
  assert.ok(current.apiRequestDomains.includes('https://new-cdn.invalid'))
  assert.doesNotMatch(
    current.apiRequestDomains.join(';'),
    /prior|old-cdn|plain/,
  )
  const key = [...storage.keys()].find((key) =>
    key.startsWith('xboard.remote-config'),
  )
  assert.ok(key)
  storage.set(
    key,
    JSON.stringify({
      ...current,
      activeApiDomain: old.activeApiDomain,
      apiDomains: old.apiDomains,
      apiRequestDomains: old.apiRequestDomains,
    }),
  )
  const restored = getCachedXboardConfig()
  assert.equal(restored.activeApiDomain, current.activeApiDomain)
  assert.deepEqual(restored.apiDomains, current.apiDomains)
  assert.deepEqual(restored.apiRequestDomains, current.apiRequestDomains)
  respond = () => new Response('api_domains=http://plain.invalid')
  const fallback = await refresh()
  assert.equal(fallback.degraded, true)
  assert.deepEqual(fallback.apiRequestDomains, current.apiRequestDomains)
})

for (const native of [true, false]) {
  test(`deadline interrupts a stalled response body (${native ? 'Tauri' : 'Web'})`, async () => {
    if (!native) delete window.__TAURI_INTERNALS__
    const reading = Promise.withResolvers()
    let expire,
      cancelled = false
    // Fire the deadline only after the first chunk so CI timing is irrelevant.
    window.setTimeout = (fn, ms) => {
      assert.equal(ms, 120)
      expire = fn
      return 1
    }
    window.clearTimeout = () => {
      expire = undefined
    }
    respond = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([65]))
          },
          pull() {
            reading.resolve()
          },
          cancel() {
            cancelled = true
          },
        }),
      )
    const pending = xboardFetch(primary, { connectTimeout: 120 })
    await reading.promise
    assert.equal(typeof expire, 'function')
    expire()
    await assert.rejects(pending, /超时/)
    assert.equal(cancelled, true)
    assert.equal(requests[0].signal.aborted, true)
    assert.equal(expire, undefined)
  })
}

test('transport enforces byte limits, blocks redirects and honors cancellation', async () => {
  respond = () => new Response('中')
  await assert.rejects(() => xboardFetch(primary, { maxBytes: 2 }), /过大/)
  respond = () => new Response(null, { status: 302 })
  await assert.rejects(() => xboardFetch(primary), /重定向/)
  assert.equal(requests.at(-1).maxRedirections, 0)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => xboardFetch(primary, { signal: controller.signal }),
    /取消/,
  )
  assert.equal(requests.length, 2)
})

test('response without a stream reader enforces the same UTF-8 byte limit', async () => {
  respond = () => ({
    status: 200,
    body: null,
    headers: new Headers(),
    text: async () => '中',
  })
  const exact = await xboardFetch(primary, { maxBytes: 3 })
  assert.equal(await exact.text(), '中')
  await assert.rejects(() => xboardFetch(primary, { maxBytes: 2 }), /过大/)
})
