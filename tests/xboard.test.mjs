// Run with Node 24: node --test tests/xboard.test.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import { formatCurrency } from '../src/services/xboard/format.ts'
import {
  buildInviteLink,
  getInviteCode,
} from '../src/services/xboard/invite.ts'
import { getCheckoutUrl, getOrderState } from '../src/services/xboard/order.ts'

test('minor units stay consistent on both sides of the old 1000 threshold', () => {
  for (const n of [0, 1, 500, 999, 1000, 1001, 29800]) {
    const expected = new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency: 'CNY',
    }).format(n / 100)
    assert.equal(formatCurrency(String(n)), expected)
  }
})

test('order/check states distinguish fulfillment from pending or terminal states', () => {
  const states = [
    'pending',
    'processing',
    'canceled',
    'completed',
    'discounted',
  ]
  for (const [index, state] of states.entries()) {
    assert.equal(getOrderState(index), state)
    assert.equal(getOrderState({ status: String(index) }), state)
  }
  for (const value of [
    null,
    true,
    'success',
    { type: -1, data: false },
    { type: 2, data: true },
  ]) {
    assert.equal(getOrderState(value), 'unknown')
  }
  const url = 'https://checkout.example.org/123'
  assert.equal(getCheckoutUrl({ type: 2, data: url }), url)
  assert.equal(getCheckoutUrl({ data: 'file:///tmp/example' }), '')
})

test('share only an active code with a clean web URL and the Android fallback order', () => {
  const code = getInviteCode([
    { code: 'no', status: 1 },
    { code: 'a+B#', status: 0 },
  ])
  assert.equal(code, 'a+B#')
  assert.equal(getInviteCode([]), '')
  const config = {
    remoteConfig: {
      invite_domain: 'example.org/app/?previous=1#old',
      official_url: 'https://site.example.org',
    },
    activeApiDomain: 'https://api.example.org',
  }
  assert.equal(
    buildInviteLink(config, code),
    'https://example.org/app/#/register?code=a%2BB%23',
  )
  config.remoteConfig.invite_domain = 'https://user@example.org/'
  assert.equal(
    buildInviteLink(config, code),
    'https://site.example.org/#/register?code=a%2BB%23',
  )
  config.remoteConfig.invite_domain = 'http://insecure.example.org'
  assert.equal(
    buildInviteLink(config, code),
    'https://site.example.org/#/register?code=a%2BB%23',
  )
  config.remoteConfig.official_url = 'file:///tmp'
  assert.equal(
    buildInviteLink(config, code),
    'https://api.example.org/#/register?code=a%2BB%23',
  )
  assert.equal(buildInviteLink(config, ''), '')
  config.activeApiDomain = 'http://api.example.org'
  assert.equal(buildInviteLink(config, code), '')
})

test('credential migration waits for native storage and serializes opt-out', async (t) => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@/utils/tauri') {
        return {
          shortCircuit: true,
          url: new URL('../src/utils/tauri.ts', import.meta.url).href,
        }
      }
      return next(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  const oldKey = 'muacloud.remembered-login-key.v1'
  const oldLogin = 'muacloud.remembered-login.v1'
  const demo = { email: 'demo@example.org', password: 'FAKE-password' }
  const keyBytes = crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, [
    'encrypt',
  ])
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(demo)),
  )
  const base64 = (bytes) => Buffer.from(bytes).toString('base64')
  const legacy = new Map([
    [oldKey, base64(keyBytes)],
    [
      oldLogin,
      JSON.stringify({ version: 1, iv: base64(iv), data: base64(data) }),
    ],
  ])
  let saved = null
  let locked = true
  const invoke = async (command, { operation }) => {
    assert.equal(command, 'remembered_login')
    if (operation === 'read') return saved
    if (operation === 'clear') saved = null
    else {
      if (locked) throw new Error('locked')
      saved = operation.save
    }
  }
  globalThis.OS_PLATFORM = 'darwin'
  globalThis.window = { __TAURI_INTERNALS__: { invoke } }
  globalThis.localStorage = {
    getItem: (key) => legacy.get(key),
    removeItem: (key) => legacy.delete(key),
  }
  t.after(() => {
    delete globalThis.window
    delete globalThis.OS_PLATFORM
    delete globalThis.localStorage
  })
  const { readRememberedLogin, saveRememberedLogin, clearRememberedLogin } =
    await import('../src/services/xboard/remembered-login.ts')
  await assert.rejects(readRememberedLogin(), /locked/)
  assert.equal(legacy.size, 2)
  locked = false
  assert.deepEqual(await readRememberedLogin(), demo)
  assert.equal(legacy.size, 0)
  assert.deepEqual(JSON.parse(saved), demo)
  globalThis.OS_PLATFORM = 'win32'
  assert.deepEqual(await readRememberedLogin(), demo)
  await Promise.all([
    saveRememberedLogin(demo.email, 'new value'),
    clearRememberedLogin(),
  ])
  assert.equal(await readRememberedLogin(), null)
  assert.equal(legacy.size, 0)
})

test('home offers plans only when account data confirms the need', async () => {
  const { getHomeState } = await import('../src/pages/xboard/home-state.ts')
  const now = 1_800_000_000_000
  const state = (subscribeInfo, extra = {}) =>
    getHomeState(
      { accountHydrated: true, servers: [], subscribeInfo, ...extra },
      now,
    ).status
  assert.equal(state(undefined, { accountHydrated: false }), 'sync')
  assert.equal(
    state(undefined, { accountHydrated: false, lastError: 'offline' }),
    'retry',
  )
  assert.equal(
    state({ error: 'offline' }, { userInfo: { plan_id: null } }),
    'retry',
  )
  assert.equal(state({}), 'retry')
  assert.equal(state({ plan: null, plan_id: null }), 'empty')
  assert.equal(state({ plan_id: 7, expired_at: now / 1000 - 1 }), 'expired')
  assert.equal(state({ plan_id: 7, expired_at: now - 1 }), 'expired')
  assert.equal(state({ plan_id: 7, expired_at: 0 }), 'retry')
  assert.equal(
    state({ plan_id: 7, expired_at: null, transfer_enable: 100, u: 10, d: 90 }),
    'exhausted',
  )
  assert.equal(
    state({ plan_id: 7, expired_at: now / 1000 - 1 }, { servers: [{ id: 1 }] }),
    'ready',
  )
})

test('switching to another proxy disables the old mode in a single request', async () => {
  const { proxyTogglePatch } = await import('../src/services/proxy-mode.ts')
  for (const mode of ['system', 'tun']) {
    const key = mode === 'system' ? 'enable_system_proxy' : 'enable_tun_mode'
    const other = mode === 'system' ? 'enable_tun_mode' : 'enable_system_proxy'
    assert.deepEqual(proxyTogglePatch(mode, true, true), {
      [key]: true,
      [other]: false,
    })
    assert.deepEqual(proxyTogglePatch(mode, true, false), { [key]: true })
    for (const previous of [true, false]) {
      assert.deepEqual(proxyTogglePatch(mode, false, previous), {
        [key]: false,
      })
    }
  }
})

test('home only advertises an available mode and never presents simultaneous activation', async () => {
  const { getHomeProxyState } = await import(
    '../src/pages/xboard/home-state.ts'
  )
  for (const system of [false, true]) {
    for (const requested of [false, true]) {
      for (const available of [false, true]) {
        const actual = getHomeProxyState(system, requested, available)
        assert.equal(actual.active, system || (requested && available))
        assert.equal(actual.needsTunReset, requested && !available)
        if (!available) assert.match(actual.help, /安装服务/)
        else if (requested) assert.match(actual.help, /打开「系统代理」/)
        else assert.match(actual.help, /打开「网卡代理」/)
        assert.match(actual.guidance, available ? /自动关闭另一项/ : /安装服务/)
        if (actual.active) {
          assert.match(
            actual.hint,
            requested && available ? /正在使用网卡代理/ : /正在使用系统代理/,
          )
        } else assert.equal(actual.hint, '')
      }
    }
  }
})

test('home retry hints match the failure without exposing raw diagnostics', async () => {
  const { getHomeRetryHint } = await import('../src/pages/xboard/home-state.ts')
  assert.match(
    getHomeRetryHint('获取线路失败，请检查网络后重试'),
    /获取线路失败/,
  )
  assert.match(getHomeRetryHint('请求超时'), /超时/)
  assert.match(getHomeRetryHint('订阅配置生成失败'), /订阅加载失败/)
  for (const message of [
    'token=test',
    'failed to fetch https://example.invalid?token=test',
    '网络超时 test',
  ]) {
    assert.doesNotMatch(getHomeRetryHint(message), /test|https:|token/)
  }
})
