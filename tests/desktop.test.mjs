import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  accountState,
  serverList,
} from '../src/services/xboard/account-state.ts'
import { isApiCdnCoolingDown } from '../src/services/xboard/api-domain-health.ts'
import {
  AI_MODE_KEY,
  clearXboardSession,
} from '../src/services/xboard/session.ts'
import {
  indexNodes,
  bestAvailable,
  autoCandidate,
  isHighRate,
  automaticTarget,
  activeAutomaticGroup,
  regionOf,
  isSelectable,
  isAutomatic,
  readCore,
  CoreReadTimeout,
} from '../src/services/xboard/nodes.ts'
import {
  orderPhase,
  checkedOrderStatus,
  trackedOrder,
  isOpenOrder,
  getCheckoutUrl,
  checkoutHint,
  getTradeNo,
  OrderRejectedError,
  orderReviewMessage,
} from '../src/services/xboard/order.ts'
import { formatCurrency } from '../src/services/xboard/format.ts'
import {
  messageIsMine,
  ticketState,
  waitingForSupport,
} from '../src/services/xboard/ticket.ts'
import { tunAction, prepareTun } from '../src/services/tun-setup.ts'
import { readProfileText } from '../src/services/xboard/profile-text.ts'
import { mock } from './desktop-fixture.mjs'

const aliases = new Map([
  ['@/services/cmds', '../src/services/cmds.ts'],
  ['@/services/xboard/nodes', '../src/services/xboard/nodes.ts'],
  ['./ai-mode', '../src/services/xboard/ai-mode.ts'],
  ['./http', './desktop-fixture.mjs'],
  ['./api-domain-health', '../src/services/xboard/api-domain-health.ts'],
  ['./profile-text', '../src/services/xboard/profile-text.ts'],
  ['./order', '../src/services/xboard/order.ts'],
  ['@/services/xboard/order', '../src/services/xboard/order.ts'],
  ['@tauri-apps/api/window', './desktop-fixture.mjs'],
  ...[
    '@tauri-apps/api/core',
    'tauri-plugin-mihomo-api',
    '@/services/notice-service',
    '@/utils/debug',
    '@/utils/tauri',
  ].map((id) => [id, './desktop-fixture.mjs']),
])
const hooks = registerHooks({
  resolve(id, context, next) {
    if (!aliases.has(id)) return next(id, context)
    return {
      url: new URL(aliases.get(id), import.meta.url).href,
      shortCircuit: true,
    }
  },
})
const { calcuProxies, calcuProxyProviders } = await import(
  '../src/services/cmds.ts'
)
const {
  ensureXboardSubscriptionProfile: sync,
  getActiveSubscriptionToken,
  managedProfileMessage,
} = await import('../src/services/xboard/subscription.ts')
const {
  createDelayDisplay,
  isDelayTimeout,
  measureDelay,
  default: delayManager,
} = await import('../src/services/delay.ts')
const { aiNodeFilter, chooseAiNode, restoreAiSelections } = await import(
  '../src/services/xboard/ai-mode.ts'
)
const { normalizeRemoteConfig, parseEnvConfig } = await import(
  '../src/services/xboard/remote-config.ts'
)
const { XboardApiClient, XBOARD_AUTH_EXPIRED_EVENT, XboardAuthExpiredError } =
  await import('../src/services/xboard/api.ts')
const { usePayment } = await import('../src/hooks/use-payment.ts')
hooks.deregister()

const uid = 'xboard-subscription-profile'
const config = { APP_NAME: 'Demo', custom_ua: 'Demo', subscribe_path: '/s' }
const client = {
  subscribeYaml: async () => 'proxies: [{name: new}]',
  webSubscribeUrl: (path, token) => 'https://example.test' + path + '/' + token,
}
const commands = () => mock.calls.map(([name]) => name)
beforeEach(() =>
  Object.assign(mock, {
    profiles: {
      current: uid,
      items: [{ uid, url: 'https://example.test/s/test' }],
    },
    calls: [],
    fetch: () => {
      throw new Error('Unexpected HTTP request')
    },
    previous: 'proxies: [{name: old}]',
    valid: true,
    providerReads: 0,
    providers: {},
    sources: {},
    order: [],
    proxies: {},
  }),
)

test('A pending account or malformed response never implies a purchase is needed', () => {
  assert.equal(accountState(undefined, 0), 'unknown')
  assert.equal(accountState({ plan_id: 1 }, 0), 'no-nodes')
  assert.equal(accountState({ plan_id: null }, 0), 'no-plan')
  assert.deepEqual(serverList({ data: [] }), [])
  for (const invalid of [undefined, {}, [{}, null], [[]], 'error'])
    assert.throws(() => serverList(invalid))
})
test('Expiry and exhausted quotas take precedence over cached nodes', () => {
  for (const expiry of [1700000000, 1700000000000])
    assert.equal(
      accountState({ expired_at: expiry }, 12, 1700000000000),
      'expired',
    )
  assert.equal(accountState({ transfer_enable: 50, d: 50 }, 1), 'exhausted')
  assert.equal(
    accountState({ transfer_enable: 50, u: 10, d: 20 }, 1),
    'available',
  )
})
test('An unresponsive core read times out and a subsequent read can succeed', async () => {
  await assert.rejects(readCore(new Promise(() => {}), 5), CoreReadTimeout)
  assert.equal(await readCore(Promise.resolve(42)), 42)
})
test('Concurrent provider reads share one request and the next refresh is independent', async () => {
  await Promise.all([
    calcuProxies(),
    calcuProxyProviders(),
    calcuProxyProviders(),
  ])
  assert.equal(mock.providerReads, 1)
  assert.deepEqual(commands(), ['get_proxy_view'])
  await calcuProxyProviders()
  assert.equal(mock.providerReads, 2)
})
test('AI exclusions use the remote list, accept names and codes and handle invalid settings safely', () => {
  const setting = (text) =>
    normalizeRemoteConfig(parseEnvConfig(text)).ai_excluded_regions
  assert.equal(setting(''), 'CN,HK,MO,RU')
  assert.equal(setting('ai_excluded_regions='), 'CN,HK,MO,RU')
  assert.equal(setting('ai_excluded_regions=[invalid]'), 'CN,HK,MO,RU')
  assert.equal(
    setting('ai_excluded_regions="中国大陆，香港;MO、俄羅斯,HK|JP"'),
    'CN,HK,MO,RU,JP',
  )
  assert.equal(
    setting('ai_excluded_regions=jp;日本,SG,瑞士,英国'),
    'JP,SG,CH,GB',
  )
  assert.equal(setting('ai_excluded_regions=JP,bogus'), 'JP,CN,HK,MO,RU')
  assert.equal(setting('ai_excluded_regions=none'), 'none')
  const codes =
    'CN,HK,MO,TW,JP,KR,SG,MY,TH,VN,PH,ID,IN,RU,TR,AE,US,CA,GB,DE,FR,NL,AU,BR,NZ,CH,ES,IT,SE,FI,PL,AR,CL,ZA,NG,KH,LA,NP,BD'
  assert.equal(setting('ai_excluded_regions=' + codes), codes)
  assert.equal(
    normalizeRemoteConfig({ ai_excluded_regions: codes }).ai_excluded_regions,
    codes,
  )
})

test('AI mode checks the exit, skips unknown labels and cannot select an unfiltered strategy', () => {
  const accept = aiNodeFilter(normalizeRemoteConfig().ai_excluded_regions)
  for (const name of [
    'HK01',
    '🇭🇰 1',
    'HKG_02',
    '澳门',
    '北京',
    '莫斯科',
    '日本 → 香港',
    'North Korea',
    '亚洲',
    '未知',
    '日本 不支持 AI',
    'US 01 GPT 不可用',
    '日本 剩余流量',
  ]) {
    assert.equal(accept({ name, type: 'SS' }), false, name)
  }
  for (const name of [
    '香港 → 東京',
    'HK -> 🇯🇵',
    'US-West',
    '新加坡 02',
    '瑞士 01',
    '台湾',
    'SGP01',
  ]) {
    assert.equal(accept({ name, type: 'SS' }), true, name)
  }
  for (const type of [
    'unknown',
    'Direct',
    'Reject',
    'Selector',
    'URLTest',
    'Fallback',
    'LoadBalance',
    'Relay',
  ]) {
    assert.equal(accept({ name: '日本', type }), false, type)
  }
  assert.equal(accept({ name: '日本', type: 'SS', all: ['HK'] }), false)
  const remote = aiNodeFilter(
    normalizeRemoteConfig({ ai_excluded_regions: '日本,CH' })
      .ai_excluded_regions,
  )
  assert(!remote({ name: '香港 → 东京', type: 'SS' }))
  assert(!remote({ name: '🇨🇭', type: 'SS' }))
  assert(remote({ name: '香港', type: 'SS' }))
  assert(!aiNodeFilter('none')({ name: '不明地区', type: 'SS' }))
})

test('AI selection uses raw core measurements, even when visible latency is ordered differently', async () => {
  const group = {
    name: 'GLOBAL',
    now: '自动选择',
    all: [
      { name: '自动选择', type: 'URLTest', raw: 1 },
      { name: '香港 01', type: 'SS', raw: 2 },
      { name: '日本 01', type: 'SS', raw: 190 },
      { name: '美国 01', type: 'SS', raw: 89 },
      { name: '新加坡', type: 'SS', raw: 10000 },
      { name: '台湾', type: 'SS', raw: -1 },
    ],
  }
  const seen = []
  const read = (item, target) => {
    assert.equal(target, 'GLOBAL')
    seen.push(item.name)
    return item.raw
  }
  const pick = (exclusions) =>
    chooseAiNode(
      group,
      aiNodeFilter(exclusions),
      read,
      10000,
      new AbortController().signal,
    )
  assert.equal((await pick('HK')).name, '美国 01')
  assert.deepEqual(seen, ['日本 01', '美国 01', '新加坡', '台湾'])
  assert.equal((await pick('HK,US')).name, '日本 01')
  assert.equal((await pick('HK,US,JP')).name, '台湾')
  assert.equal(await pick('HK,US,JP,TW'), undefined)
  assert.equal((await pick('none')).name, '香港 01')
})

test('AI selection keeps an untested eligible exit, rejects timeouts and aborts obsolete work', async () => {
  const group = {
    name: 'Main',
    now: 'JP01',
    all: [
      { name: 'US01', type: 'SS' },
      { name: 'JP01', type: 'SS' },
    ],
  }
  const signal = new AbortController().signal
  const accept = aiNodeFilter('HK')
  assert.equal(
    (await chooseAiNode(group, accept, () => -1, 5000, signal)).name,
    'JP01',
  )
  for (const result of [0, 5000, 1e6, NaN]) {
    assert.equal(
      await chooseAiNode(group, accept, () => result, 5000, signal),
      undefined,
    )
  }
  assert.equal(
    await chooseAiNode(group, accept, () => 12, 5000, AbortSignal.abort()),
    undefined,
  )
})

test('AI selection distinguishes untested nodes from actual timeouts in the shared snapshot', () => {
  const node = { name: '日本 03', type: 'SS', history: [] }
  const timedOut = () =>
    isDelayTimeout(delayManager.getDelayFix(node, 'GLOBAL'), 10000)
  assert(aiNodeFilter('HK')(node))
  assert.equal(timedOut(), false)
  node.history.push({ delay: 0, time: new Date().toISOString() })
  assert.equal(timedOut(), true)
  node.history.push({ delay: 51, time: new Date().toISOString() })
  assert.equal(timedOut(), false)
})

test('AI recovery continues after rejected and failed switches', async () => {
  const selections = ['first', 'missing', 'last'].map((group) => ({
    group,
    node: '日本',
  }))
  const attempts = []
  const failed = await restoreAiSelections(selections, async ({ group }) => {
    attempts.push(group)
    if (group === 'first') throw new Error('offline')
    return group !== 'missing'
  })
  assert.equal(failed, 2)
  assert.deepEqual(attempts, ['first', 'missing', 'last'])
})

test('A completed logout removes remembered AI selections without clearing unrelated preferences', (t) => {
  const old = globalThis.window
  t.after(() => {
    globalThis.window = old
  })
  const keys = new Set([
    AI_MODE_KEY,
    'xboard.session.v1',
    'muacloud.favorites:demo',
  ])
  globalThis.window = {
    localStorage: { removeItem: (key) => keys.delete(key) },
  }
  clearXboardSession()
  assert.deepEqual([...keys], ['muacloud.favorites:demo'])
})

test('High-rate labels are backups above 5x, including decimal and full-width suffixes', () => {
  for (const name of [
    '高倍率 日本 1x',
    '美国 [9x]',
    '日本 10X',
    '德国 5.1 ×',
    '台湾【６ｘ】',
  ]) {
    assert.ok(isHighRate(name), name)
  }
  for (const name of [
    '日本 12',
    '日本 1x',
    '台湾 2X',
    '日本 5x',
    '东京 [0.8x]',
    '日本 5.00×',
    '美国 10x20',
  ]) {
    assert.ok(!isHighRate(name), name)
  }
})

test('Ordinary and AI choices wait for regular exits and only fall back within eligible regions', async () => {
  const all = [
    { name: '香港 1x', type: 'SS', delay: 20 },
    { name: '日本 [高倍率] 9x', type: 'SS', delay: 2 },
    { name: '新加坡 10x', type: 'SS', delay: 3 },
    { name: '日本 5x', type: 'SS', delay: 80 },
    { name: '美国 2x', type: 'SS', delay: 120 },
    { name: '流量重置 日本', type: 'SS', delay: 1 },
  ]
  const group = { name: '节点选择', now: all[1].name, all }
  const rows = () => all.map((node) => ({ node, delay: node.delay }))
  const pickAi = () =>
    chooseAiNode(
      group,
      aiNodeFilter('HK'),
      (node) => node.delay,
      5000,
      new AbortController().signal,
    )
  assert.equal(bestAvailable(rows(), 5000).node, all[0])
  assert.equal(await pickAi(), all[3])
  all[0].delay = 5000
  all[3].delay = 0
  assert.equal(bestAvailable(rows(), 5000).node, all[4])
  for (const pending of [-1, -2]) {
    all[4].delay = pending
    assert.equal(autoCandidate(rows(), 5000).node, all[4])
    assert.equal(bestAvailable(rows(), 5000), undefined)
    assert.equal(await pickAi(), all[4])
  }
  all[4].delay = 1e6
  assert.equal(bestAvailable(rows(), 5000).node, all[1])
  all[0].delay = 10
  assert.equal(await pickAi(), all[1])
  all[4].delay = 200
  assert.equal(await pickAi(), all[4])
})

test('Only active automatic groups are adjusted, respecting fallback order and manual overrides', () => {
  const all = ['美国 10x', '日本 1x', '台湾 2x'].map((name, i) => ({
    name,
    type: 'SS',
    delay: [12, 90, 45][i],
  }))
  const auto = { name: '自动选择', type: 'URLTest', now: all[0].name, all }
  const selector = { name: '节点选择', type: 'Selector', now: auto.name }
  const root = { name: 'GLOBAL', type: 'Selector', now: selector.name }
  const resolve = () => activeAutomaticGroup(root, [auto, selector])
  const plan = (owned) => automaticTarget(auto, owned, (n) => n.delay, 5000)
  assert.equal(resolve(), auto)
  assert.equal(plan(), '台湾 2x')
  auto.type = 'Fallback'
  assert.equal(plan(), '日本 1x')
  auto.fixed = auto.now
  assert.equal(plan(), undefined)
  auto.fixed = auto.now = all[1].name
  assert.equal(plan(auto.fixed), undefined)
  assert.equal(
    automaticTarget(
      { ...auto, all: all.slice(1) },
      auto.fixed,
      (n) => n.delay,
      5000,
    ),
    '',
  )
  all[1].delay = 5000
  assert.equal(plan(auto.fixed), '台湾 2x')
  all[2].delay = 0
  assert.equal(plan(auto.fixed), '')
  auto.fixed = ''
  auto.now = all[0].name
  assert.equal(plan(), undefined)
  all[2].delay = 210
  assert.equal(plan(), '台湾 2x')
  selector.now = all[0].name
  assert.equal(resolve(), undefined)
  selector.now = selector.name
  assert.equal(resolve(), undefined)
})

test('Startup snapshots fill and sort the simple list without requesting a delay test', async () => {
  const groupName = 'startup'
  const names = ['US01', 'HK01', 'JP01', 'HK02']
  mock.proxies = {
    [groupName]: { name: groupName, type: 'Selector', all: names },
    ...Object.fromEntries(
      names.map((name) => [name, { name, type: 'SS', history: [] }]),
    ),
  }
  const display = createDelayDisplay()
  const read = async () => {
    const { groups } = await calcuProxies()
    const group = groups[0]
    const rows = await indexNodes(
      group,
      (node, name) => delayManager.getDelayFix(node, name),
      new AbortController().signal,
    )
    const ranked = display.sortByDelay(
      rows,
      10000,
      (r) => r.delay,
      (r) => r.node,
    )
    for (const { node, delay } of ranked) {
      assert.equal(
        delay,
        delayManager.getProxyDelayState(node, groupName).delay,
      )
    }
    return ranked.map(({ node, delay }) =>
      display.latencyLabel(delay, 10000, node),
    )
  }
  assert.deepEqual(await read(), Array(4).fill('未测速'))
  mock.proxies.US01.history = [{ delay: 200 }]
  mock.proxies.JP01.history = [{ delay: 200 }]
  assert.deepEqual(await read(), ['57', '114', '未测速', '未测速'])
  mock.proxies.HK01.history = [{ delay: 200 }]
  mock.proxies.HK02.history = [{ delay: 0 }]
  assert.deepEqual(await read(), ['40', '57', '114', '超时'])
  assert.deepEqual(commands(), Array(3).fill('get_proxy_view'))
  assert.equal(mock.providerReads, 0)
})
test('The core and manual checks share the latest result, including provider nodes', () => {
  for (const provider of [undefined, 'demo']) {
    const group = 'history-' + provider
    const cached = delayManager.setDelay('HK01', group, 75)
    const sample = (offset, delay) => ({
      time: new Date(cached.updatedAt + offset).toISOString(),
      delay,
    })
    const node = {
      name: 'HK01',
      type: 'SS',
      provider,
      history: [sample(-500, 300)],
    }
    assert.equal(delayManager.getDelayFix(node, group), 75)
    node.history.push(sample(500, 110))
    assert.equal(delayManager.getDelayFix(node, group), 110)
    assert.equal(delayManager.getProxyDelayState(node, group).delay, 110)
    node.history.push(sample(1000, 0))
    assert.equal(
      createDelayDisplay().latencyLabel(delayManager.getDelayFix(node, group)),
      '超时',
    )
    delayManager.setDelay(node.name, group, -2)
    assert.equal(delayManager.getDelayFix(node, group), -2)
  }
})
test('A large first snapshot yields before completing and preserves provider and core ordering', async () => {
  const all = Array.from({ length: 15000 }, (_, i) => 'HK' + i)
  const nodes = all.map((name) => ({ type: 'SS', name }))
  mock.providers = { demo: { vehicleType: 'HTTP', proxies: nodes } }
  mock.proxies = {
    GLOBAL: { name: 'GLOBAL', all: ['Main', 'Other'] },
    Other: { name: 'Other', all: ['missing'] },
    Main: { name: 'Main', all },
    HK1: nodes[1],
  }
  let yielded = false
  setTimeout(() => {
    yielded = true
  }, 0)
  const data = await calcuProxies()
  assert.ok(yielded)
  assert.deepEqual(
    data.groups.map((g) => g.name),
    ['Main', 'Other'],
  )
  assert.equal(data.groups[0].all.length, 15000)
  assert.equal(data.groups[0].all[14999].provider, 'demo')
  assert.equal(data.groups[0].all[1], nodes[1])
  assert.equal(data.groups[1].all[0].type, 'unknown')
})
test('Remote scale changes all regional indicators together, in both views', () => {
  const samples = [1, 100, 120, 200, 250, 500, 1000, 9999]
  const defaults = [30, 35, 36, 40, 42, 49, 57, 75]
  const minScale = [30, 31, 31, 32, 33, 35, 40, 65]
  const maxScale = [30, 40, 41, 46, 49, 57, 65, 77]
  for (const [input, expected] of [
    ['', defaults],
    ['delay_display_scale=invalid', defaults],
    ['delay_display_scale="0.5"', defaults],
    ['delay_display_scale=0.1', minScale],
    ['delay_display_scale=0.01', minScale],
    ['delay_display_scale=1', maxScale],
    ['delay_display_scale=2', maxScale],
  ]) {
    const config = normalizeRemoteConfig(parseEnvConfig(input))
    const display = createDelayDisplay(config.delay_display_scale)
    samples.forEach((ms, i) => {
      assert.equal(
        display.formatDelay(ms, 10000, '香港 01'),
        String(expected[i]),
        input,
      )
      assert.equal(
        display.latencyLabel(ms, 10000, { name: '自动选择', now: 'HK01' }),
        String(expected[i]),
        input,
      )
    })
  }
})
test('Regional bands are stable, preserve within-region order and stay in 30–199', () => {
  const labels = createDelayDisplay()
  const names = ['香港', '东京', '新加坡', '美国', '德国']
  assert.deepEqual(
    names.map((name) => labels.latencyLabel(200, 10000, name)),
    ['40', '57', '65', '114', '124'],
  )
  for (const name of [...names, '🇧🇷', '🇿🇦', '其他', '']) {
    for (const scale of [0.1, 0.5, 1]) {
      const display = createDelayDisplay(scale)
      let previous = 30
      for (const raw of [
        1, 5, 80, 100, 200, 500, 1000, 2499, 4000, 9999, 30000, 100000,
      ]) {
        const text = display.latencyLabel(raw, 100001, name)
        assert.equal(display.formatDelay(raw, 100001, name), text)
        assert.match(text, /^[0-9]{2,3}$/)
        const value = Number(text)
        assert.ok(Number.isInteger(value) && value >= previous && value <= 199)
        previous = value
      }
    }
  }
  assert.equal(regionOf('🇭🇰 01'), '香港')
  assert.equal(regionOf('HKG_1'), '香港')
  assert.equal(regionOf('香港 → 東京'), '日本')
  assert.equal(regionOf('SGP01'), '新加坡')
  assert.equal(regionOf('印度尼西亚'), '印尼')
  assert.equal(regionOf('US-West'), '美国')
  assert.equal(regionOf('Default'), '其他')
})
test('Distinct slow nodes no longer collapse to 100 ms after reading cache and history', async () => {
  const raw = [973, 1000, 1200, 1500, 2000, 2499, 4000]
  const group = {
    name: 'latency-regression',
    all: raw.map((delay, i) => ({
      name: 'HK' + i,
      type: 'SS',
      history: [{ delay }],
    })),
  }
  for (const [i, node] of group.all.entries()) {
    if (i % 2 === 0) delayManager.setDelay(node.name, group.name, raw[i])
  }
  const rows = await indexNodes(
    group,
    (node, name) => delayManager.getDelayFix(node, name),
    new AbortController().signal,
  )
  const { latencyLabel } = createDelayDisplay(0.5)
  assert.deepEqual(
    rows.map((row) => row.delay),
    raw,
  )
  assert.deepEqual(
    rows.map((row) => latencyLabel(row.delay, 10000, row.node)),
    ['57', '57', '59', '62', '65', '67', '71'],
  )
  assert.equal(bestAvailable(rows, 10000), rows[0])
})
test('A scale refresh reuses the raw delay and never hides a timeout', () => {
  delayManager.setDelay('test', 'group', 200)
  const raw = () => delayManager.getDelay('test', 'group')
  const initial = createDelayDisplay()
  const updated = createDelayDisplay(1)
  assert.equal(initial.latencyLabel(raw()), '64')
  assert.equal(updated.latencyLabel(raw()), '86')
  assert.equal(raw(), 200)
  for (const display of [initial, updated]) {
    assert.equal(display.latencyLabel(-2), '测速中')
    assert.equal(display.latencyLabel(-1), '未测速')
    assert.equal(display.latencyLabel(0), '超时')
    assert.equal(display.latencyLabel(1e6), '超时')
    assert.equal(display.latencyLabel(raw(), 200), '超时')
    assert.equal(display.formatDelay(raw(), 200), 'Timeout')
  }
})
test('Manual latency sort matches visible numbers and keeps automatic selection independent', () => {
  const list = Object.freeze([
    { name: '未测', delay: -1 },
    { name: 'US01', delay: 30 },
    { name: '自动选择', now: 'JP01', delay: 1600 },
    { name: '香港 01', delay: 1200 },
    { name: '异常', delay: 1e6 },
    { name: '超时', delay: 2000 },
    { name: 'HK02', delay: 971 },
    { name: 'HK03', delay: 970 },
    { name: '测试中', delay: -2 },
    { name: '无应答', delay: 0 },
  ])
  const display = createDelayDisplay()
  const sorted = display.sortByDelay(
    list,
    2000,
    (row) => row.delay,
    (row) => row,
  )
  assert.deepEqual(
    sorted.map((r) => r.name),
    [
      'HK03',
      'HK02',
      '香港 01',
      '自动选择',
      'US01',
      '未测',
      '异常',
      '超时',
      '测试中',
      '无应答',
    ],
  )
  assert.deepEqual(
    sorted.slice(0, 5).map((r) => display.latencyLabel(r.delay, 2000, r)),
    ['57', '57', '59', '86', '101'],
  )
  assert.equal(list[0].name, '未测')
  const rows = list.map((row) => ({
    delay: row.delay,
    node: { ...row, type: 'SS' },
  }))
  assert.equal(bestAvailable(rows, 2000).node.name, 'US01')
})
test('A changed remote scale can change the order without remeasuring nodes', () => {
  const items = [
    { name: '日本 01', delay: 150 },
    { name: '香港 01', delay: 1200 },
  ]
  for (const [scale, first] of [
    [0.1, '香港 01'],
    [0.5, '日本 01'],
  ]) {
    const display = createDelayDisplay(scale)
    const sorted = display.sortByDelay(
      items,
      10000,
      (row) => row.delay,
      (row) => row,
    )
    assert.equal(sorted[0].name, first)
    const values = sorted.map((row) =>
      Number(display.formatDelay(row.delay, 10000, row)),
    )
    assert.ok(values[0] < values[1])
  }
})
test('Home delay colors distinguish reachable, timed out and untested nodes', () => {
  assert.equal(delayManager.formatDelayColor(800, 1000), 'success.main')
  assert.equal(delayManager.formatDelayColor(1000, 1000), 'error.main')
  assert.equal(delayManager.formatDelayColor(0), 'error.main')
  assert.equal(delayManager.formatDelayColor(-1), '')
  assert.equal(delayManager.formatDelayColor(-2), '')
})
test('Suggestions exclude timeouts, direct routes and automated groups', () => {
  assert.equal(regionOf('HK01'), '香港')
  assert.equal(regionOf('东京 01'), '日本')
  assert.equal(isAutomatic('URLTest'), true)
  assert.equal(isSelectable({ name: 'DIRECT', type: 'Direct' }), false)
  const rows = [0, 1, -1, 6000, 40, 26].map((delay, i) => ({
    delay,
    node: { type: i === 1 ? 'Selector' : 'SS' },
  }))
  assert.equal(bestAvailable(rows, 5000), rows[5])
  assert.equal(bestAvailable(rows.slice(0, 4), 5000), undefined)
})
test('Unchanged active profile only refreshes metadata', async () => {
  assert.equal(await getActiveSubscriptionToken(), 'test')
  mock.previous = await client.subscribeYaml()
  assert.equal(await sync(client, 'test', config), uid)
  assert.deepEqual(
    commands().filter((x) => !x.startsWith('get_')),
    ['read_profile_file', 'patch_profile'],
  )
})
test('Missing managed files take the validated repair path without creating a second profile', async () => {
  mock.previous = ''
  assert.equal(await sync(client, 'test', config), uid)
  assert.deepEqual(commands(), [
    'get_profiles',
    'read_profile_file',
    'save_profile_file',
    'patch_profile',
  ])
  assert.equal(mock.calls[1][1].managedSync, true)
  assert.equal(mock.calls[2][1].managedSync, true)
})
test('A read error cannot overwrite an inaccessible profile', async () => {
  mock.previous = Promise.reject(new Error('文件被占用'))
  await assert.rejects(sync(client, 'test', config), /文件被占用/)
  assert.deepEqual(commands(), ['get_profiles', 'read_profile_file'])
  assert.match(managedProfileMessage('managed_profile_read_failed'), /占用/)
  assert.match(
    managedProfileMessage('managed_profile_backup_failed'),
    /保留原文件/,
  )
  assert.match(
    managedProfileMessage('managed_profile_write_failed'),
    /写入权限/,
  )
  assert.equal(
    managedProfileMessage('file:///private/customer.yaml'),
    undefined,
  )
})
test('Changed active profile is saved once without another activation or restart', async () => {
  await sync(client, 'test', config)
  assert.deepEqual(commands(), [
    'get_profiles',
    'read_profile_file',
    'save_profile_file',
    'patch_profile',
  ])
})
test('Malformed or rejected updates never activate a profile', async () => {
  for (const value of ['', '<html>bad response</html>'])
    await assert.rejects(
      sync({ ...client, subscribeYaml: async () => value }, 'test', config),
    )
  assert.deepEqual(commands(), [])
  mock.valid = false
  await assert.rejects(sync(client, 'test', config))
  assert.deepEqual(commands(), [
    'get_profiles',
    'read_profile_file',
    'save_profile_file',
  ])
})
test('A different account gets its own profile without deleting or changing any previous profile', async () => {
  mock.profiles.items.push({ uid: 'custom', name: 'Demo 订阅' })
  assert.equal(await sync(client, 'another', config), 'new-profile')
  assert.deepEqual(commands(), [
    'get_profiles',
    'create_profile',
    'patch_profile',
    'patch_profiles_config',
  ])
  assert.equal(mock.calls[2][1].index, 'new-profile')
  assert.equal(mock.calls[3][1].profiles.current, 'new-profile')
})
test('A stale download after logout does not write files', async () => {
  await assert.rejects(sync(client, 'test', config, {}, () => false))
  assert.deepEqual(commands(), [])
})
test('A wrapped creation receipt keeps its exact trade number and rejects invalid payment targets', () => {
  const trade = '20261221000000012345'
  for (const value of [
    trade,
    { trade_no: trade },
    { data: trade, message: '成功' },
    { data: { tradeNo: trade } },
  ]) {
    assert.equal(getTradeNo(value), trade)
  }
  for (const value of [
    false,
    true,
    ' ',
    'false',
    'success',
    0,
    Number.MAX_SAFE_INTEGER + 1,
    { data: true },
    { data: {} },
    { trade_no: {} },
    '服务暂不可用',
    'https://example.test',
  ]) {
    assert.equal(getTradeNo(value), '')
  }
})
test('A CDN login failure expires the session once without repeating or cooling down a write', async (t) => {
  const old = globalThis.window
  t.after(() => {
    globalThis.window = old
  })
  globalThis.window = new EventTarget()
  const events = []
  window.addEventListener(XBOARD_AUTH_EXPIRED_EVENT, (e) =>
    events.push(e.detail.status),
  )
  const cdn = 'https://auth-cdn.test'
  const api = new XboardApiClient('https://origin.test', 'demo', [], [cdn])
  let writes = 0
  for (const method of [
    'saveOrder',
    'checkoutOrder',
    'cancelOrder',
    'createTicket',
    'replyTicket',
    'closeTicket',
  ]) {
    for (const status of [403, 401]) {
      mock.fetch = async (url, options) => {
        writes++
        assert.equal(options.method, 'POST')
        assert.equal(new URL(url).origin, cdn)
        return Response.json(
          { status: 'fail', message: '登录已过期，请重新登录' },
          { status },
        )
      }
      await assert.rejects(api[method]('demo', {}), XboardAuthExpiredError)
      assert.equal(events.at(-1), status)
      assert.equal(events.length, writes)
      assert.equal(isApiCdnCoolingDown(cdn), false)
    }
  }
  assert.equal(writes, 12)
})
test('A CDN block page cannot log out an account or resend payment', async () => {
  const cdn = 'https://block-cdn.test'
  const api = new XboardApiClient('https://origin.test', 'demo', [], [cdn])
  let writes = 0
  mock.fetch = async () => {
    writes++
    return new Response('<html>Forbidden</html>', { status: 403 })
  }
  await assert.rejects(
    api.checkoutOrder('demo', {}),
    (e) =>
      !(e instanceof XboardAuthExpiredError) && !e.message.includes('html'),
  )
  assert.equal(writes, 1)
  assert(isApiCdnCoolingDown(cdn))
})
test('Checkout business errors give safe advice without a second charge or CDN cooldown', async () => {
  const cdn = 'https://checkout-cdn.test'
  const api = new XboardApiClient('https://origin.test', 'test', [], [cdn])
  const cases = [
    [422, { message: '该支付渠道维护中' }, /维护/],
    [200, { status: 'fail', message: '余额不足' }, /余额不足/],
    [500, { message: '金额超限' }, /限额/],
    [400, { errors: { method: ['不支持该付款方式'] } }, /不支持该付款方式/],
    [200, { status: 'fail' }, /暂时无法发起支付/],
    [422, { message: '内部错误 token=secret' }, /暂时无法发起支付/],
  ]
  let writes = 0
  for (const [status, body, reason] of cases) {
    mock.fetch = async () => {
      writes++
      return Response.json(body, { status })
    }
    await assert.rejects(
      api.checkoutOrder('demo', {}),
      (e) =>
        e instanceof OrderRejectedError &&
        reason.test(e.message) &&
        e.message.includes('避免重复付款') &&
        !e.message.includes('secret'),
    )
    assert.equal(isApiCdnCoolingDown(cdn), false)
  }
  assert.equal(writes, cases.length)
})
test('Unsupported payment links give guidance while balance payments can finish without a browser', () => {
  for (const invalid of [
    'weixin://wxpay/mock',
    'https://',
    { data: 'file:///demo' },
    { type: 1 },
    null,
  ]) {
    assert.equal(getCheckoutUrl(invalid), '')
    assert.match(checkoutHint(invalid), /支付链接/)
  }
  assert.match(checkoutHint(false), /未能发起支付/)
  assert.equal(checkoutHint({ type: 2, data: true }), '')
  assert.equal(checkoutHint(true), '')
})
test('Order creation uses the last working domain once, even if the receipt is lost', async () => {
  const api = new XboardApiClient('https://slow.test', 'test', [
    'https://working.test',
  ])
  const writes = []
  mock.fetch = async (url, options) => {
    if (options.method === 'GET') {
      if (url.startsWith('https://slow.test/')) throw new Error('network error')
      return Response.json({ data: [{ id: 1 }] })
    }
    writes.push([url, JSON.parse(options.body)])
    throw new Error('network error')
  }
  await api.plans('demo')
  const payload = { plan_id: 1, period: 'month_price' }
  await assert.rejects(api.saveOrder('demo', payload), /无法连接/)
  assert.deepEqual(writes, [
    ['https://working.test/api/v1/user/order/save', payload],
  ])
})
test('Orders get the longer timeout and explicit rejections do not mark a working domain offline', async () => {
  const api = new XboardApiClient(
    'https://origin.test',
    'test',
    [],
    ['https://fast.test'],
  )
  const writes = []
  const cases = [
    [200, { status: 'fail', message: '您还有未支付的订单' }, /未支付/, true],
    [422, { errors: { period: ['该套餐不支持这个周期'] } }, /周期/, false],
    [500, { message: '该套餐已售罄' }, /已售罄/, false],
    [200, { success: false, msg: '优惠码已失效' }, /优惠码/, false],
  ]
  for (const [status, body, pattern, pending] of cases) {
    mock.fetch = async (url, options) => {
      writes.push([url, options.connectTimeout])
      return Response.json(body, { status })
    }
    await assert.rejects(
      api.saveOrder('demo', {}),
      (error) =>
        error instanceof OrderRejectedError &&
        error.pending === pending &&
        pattern.test(error.message),
    )
  }
  assert.equal(writes.length, cases.length)
  for (const [url, ms] of writes) {
    assert.equal(url, 'https://fast.test/api/v1/user/order/save')
    assert.equal(ms, 8000)
  }
})
test('Missing or broken receipts only guide users to review the latest orders', async () => {
  const api = new XboardApiClient('https://origin.test', 'test')
  let submits = 0
  mock.fetch = async () => {
    submits++
    return new Response('<html>timeout</html>', { status: 504 })
  }
  await assert.rejects(
    api.saveOrder('demo', {}),
    (error) => !(error instanceof OrderRejectedError),
  )
  assert.equal(submits, 1)
  assert.match(orderReviewMessage(undefined), /查不到订单记录/)
  assert.match(orderReviewMessage([]), /暂未查到/)
  assert.match(orderReviewMessage([], true), /列表里暂时没找到/)
  assert.match(orderReviewMessage([{ order_status: 0 }]), /核对套餐和金额/)
  assert.match(orderReviewMessage([{ status: 1 }]), /正在开通/)
  assert.doesNotMatch(orderReviewMessage([{ status: 3 }]), /支付成功|已完成/)
})
test('Only verified status 3 is complete. A checkout response cannot authorize a second payment', () => {
  for (const status of [
    1,
    true,
    false,
    null,
    undefined,
    'paid',
    'success',
    {},
    '',
  ])
    assert.equal(orderPhase(status), 'unconfirmed')
  for (const status of [2, 4]) assert.equal(orderPhase(status), 'closed')
  assert.equal(orderPhase('0'), 'payable')
  assert.equal(orderPhase(3), 'complete')
  assert.equal(getCheckoutUrl({ type: 2, data: true }), '')
  assert.equal(getCheckoutUrl({ url: 'file:///demo' }), '')
  assert.equal(getTradeNo({ data: { trade_no: 'DL01' } }), 'DL01')
  assert.match(formatCurrency(990), /9[.]90$/)
})

const receipt = { trade_no: 'MC-789', status: 0, total_amount: 17688 }
test('The pending receipt survives a slow list without picking another trade', () => {
  const different = { trade_no: 'MC-123', status: 0, total_amount: 900 }
  for (const orders of [undefined, [], [different]]) {
    assert.deepEqual(trackedOrder(receipt, orders), receipt)
  }
  const opening = trackedOrder(receipt, [different, { ...receipt, status: 1 }])
  assert.equal(opening.status, '1')
  assert.equal(trackedOrder(opening, [receipt]).status, '1')
  for (const status of [2, 3, 4]) {
    const updated = trackedOrder({ ...receipt, status }, [receipt])
    assert.equal(isOpenOrder(updated), false)
  }
})
test('Payment results require an explicit status for the same trade', () => {
  for (const value of [
    0,
    { order_status: '0' },
    { data: { status: 0, trade_no: 'MC-789' } },
  ])
    assert.equal(checkedOrderStatus(value, receipt.trade_no), '0')
  for (const value of [
    null,
    true,
    false,
    { data: true },
    { status: [0] },
    { status: 0, trade_no: 'OTHER' },
  ])
    assert.equal(checkedOrderStatus(value, receipt.trade_no), '')
  assert.equal(
    getCheckoutUrl('https://example.test/pay'),
    'https://example.test/pay',
  )
  assert.equal(getCheckoutUrl('file:///demo'), '')
})

// Render the actual hook once without a webview. Its task ref and the mock
// server let these tests observe writes independently of the button labels.
function checkoutFixture(t, read) {
  const writes = []
  let refreshes = 0
  let controls
  const server = {
    checkOrder: async (_, id) => read(id),
    async checkoutOrder(_, payload) {
      writes.push(['pay', payload])
      return { type: 1, data: 'https://example.test/pay' }
    },
    async cancelOrder(_, id) {
      writes.push(['cancel', id])
      return true
    },
  }
  function Fixture() {
    controls = usePayment(
      { authData: 'demo' },
      server,
      async () => {
        refreshes++
        return true
      },
      async () => [],
    )
    return null
  }
  renderToStaticMarkup(createElement(Fixture))
  t.after(() => controls.clearPayment())
  return { ...controls, writes, refreshCount: () => refreshes }
}

test('An outstanding background read cannot block resuming the same order or overwrite a newer action', async (t) => {
  const old = Promise.withResolvers()
  let reads = 0
  const { beginPayment, manageOrder, writes, refreshCount } = checkoutFixture(
    t,
    () => (++reads === 1 ? old.promise : 0),
  )
  await beginPayment().pay(receipt, '2')
  const resume = manageOrder(receipt, 'pay', '2')
  assert.equal(manageOrder(receipt, 'pay', '2'), undefined)
  assert.equal(manageOrder(receipt, 'cancel', '2'), undefined)
  await resume
  old.resolve(3)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(refreshCount(), 0)
  assert.deepEqual(writes, [
    ['pay', { trade_no: receipt.trade_no, method: '2' }],
    ['pay', { trade_no: receipt.trade_no, method: '2' }],
  ])
  assert.deepEqual(commands(), ['open_web_url', 'open_web_url'])
  await manageOrder(receipt, 'check', '2')
  assert.equal(writes.length, 2)
  assert.equal(reads, 4)
})
test('A manual result check only refreshes entitlements after confirmation', async (t) => {
  let status = 0
  const { manageOrder, writes, refreshCount } = checkoutFixture(t, () => status)
  for (status of [0, 1, 3]) {
    await manageOrder(receipt, 'check', '1')
    assert.equal(refreshCount(), status === 3 ? 1 : 0)
  }
  assert.deepEqual(writes, [])
  assert.deepEqual(commands(), [])
})
test('An older pending status cannot reopen a processing order', async (t) => {
  const { manageOrder, writes } = checkoutFixture(t, () => 0)
  const opening = { ...receipt, status: 1 }
  await manageOrder(opening, 'pay', '1')
  await manageOrder(opening, 'cancel', '1')
  assert.deepEqual(writes, [])
})
test('Confirmation checks before cancelling, sends once, then verifies the result', async (t) => {
  const ids = []
  const { manageOrder, writes } = checkoutFixture(t, (id) => {
    ids.push(id)
    return ids.length === 1 ? 0 : 2
  })
  const cancel = manageOrder(receipt, 'cancel', '1')
  assert.equal(manageOrder(receipt, 'cancel', '1'), undefined)
  await cancel
  assert.deepEqual(ids, [receipt.trade_no, receipt.trade_no])
  assert.deepEqual(writes, [['cancel', receipt.trade_no]])
})
test('A late payment, closed order, mismatched reply or failed check blocks both writes', async (t) => {
  for (const result of [
    1,
    2,
    3,
    4,
    true,
    { status: 0, trade_no: 'OTHER' },
    undefined,
  ]) {
    const { manageOrder, writes } = checkoutFixture(t, () => {
      if (result === undefined) throw Error('offline')
      return result
    })
    await manageOrder(receipt, 'pay', '1')
    await manageOrder(receipt, 'cancel', '1')
    assert.deepEqual(writes, [])
  }
})
test('Clearing the current payment invalidates an in-flight preflight check', async (t) => {
  const check = Promise.withResolvers()
  const { clearPayment, manageOrder, writes } = checkoutFixture(
    t,
    () => check.promise,
  )
  const task = manageOrder(receipt, 'pay', '1')
  clearPayment()
  check.resolve(0)
  await task
  assert.deepEqual(writes, [])
})

const { supportProfile, createSupportChat } = await import(
  '../src/services/xboard/support.ts'
)
const profileFor = (email, plan = '标准套餐') =>
  supportProfile(
    email,
    {
      email,
      balance: 523,
      uuid: 'private-uuid',
      auth_data: 'private-credential',
    },
    {
      plan: { name: plan },
      u: '1073741824',
      d: 2147483648,
      transfer_enable: 10737418240,
      expired_at: new Date(2030, 4, 5, 6, 7, 8).getTime() / 1000,
      token: 'private-token',
      subscribe_url: 'private-url',
    },
    'Demo',
    'windows',
  )
test('Support receives website-compatible fields and no private identifiers', () => {
  const profile = profileFor('test@example.test')
  assert.deepEqual(profile, {
    email: 'test@example.test',
    data: {
      email: 'test@example.test',
      client_name: 'Demo',
      client_type: 'windows_client',
      auth_state: 'signed_in',
      system_type: 'windows',
      Balance: '5.23',
      Plan: '标准套餐',
      ExpireTime: '2030-05-05 06:07:08',
      UsedTraffic: '3.00 GB',
      AllTraffic: '10.00 GB',
    },
  })
  const noPlan = supportProfile(
    undefined,
    { balance: 0 },
    {
      email: 'test@example.test',
      expired_at: null,
      plan_id: null,
      u: 0,
      d: 0,
      transfer_enable: 0,
    },
    'Demo',
    'macos',
  )
  assert.equal(noPlan.data.Balance, '0')
  assert.equal(noPlan.data.Plan, '')
  assert.equal(noPlan.data.ExpireTime, '')
  assert.equal(noPlan.data.UsedTraffic, '0.00 KB')
  assert.equal(
    supportProfile('u@example.test', undefined, undefined, 'Demo', 'macos').data
      .Balance,
    undefined,
  )
})
function supportFixture(initialEmail = null) {
  let email = initialEmail
  const events = {}
  const calls = []
  const sdk = {
    push(command) {
      const [type, key, value] = command
      if (type === 'on') events[key] = value
      if (type === 'off') delete events[key]
      if (key === 'session:reset') email = null
      if (key === 'user:email') email = value[0]
      calls.push(command)
    },
    get(k) {
      return k === 'user:email' ? email : null
    },
  }
  const chat = createSupportChat(
    () => sdk,
    () => {},
  )
  const stop = chat.listen()
  return { chat, calls, events, stop }
}
test('Hiding the support launcher survives profile updates, explicit chat and closing', () => {
  const { chat, calls, events, stop } = supportFixture()
  chat.setLauncherVisible(false)
  chat.update(profileFor('a@example.test'))
  events['session:loaded']()
  assert.equal(calls.at(-1)[1], 'chat:hide')
  assert(!calls.some(([, method]) => method === 'chat:show'))
  events['chat:opened']()
  assert.equal(calls.at(-1)[1], 'chat:hide')
  chat.open()
  assert.deepEqual(
    calls.slice(-2).map(([, method]) => method),
    ['chat:show', 'chat:open'],
  )
  events['chat:opened']()
  chat.update(profileFor('a@example.test', '新套餐'))
  assert.equal(calls.at(-1)[1], 'chat:show')
  events['chat:closed']()
  assert.equal(calls.at(-1)[1], 'chat:hide')
  chat.update(profileFor('a@example.test'))
  assert.equal(calls.at(-1)[1], 'chat:hide')
  chat.setLauncherVisible(true)
  assert.equal(calls.at(-1)[1], 'chat:show')
  assert(!calls.some(([, method]) => method === 'session:reset'))
  stop()
  assert.deepEqual(events, {})
})
test('A hidden chat can be opened while loading and stays hidden on account change', () => {
  const { chat, calls, events } = supportFixture()
  chat.setLauncherVisible(false)
  chat.update(profileFor('a@example.test'))
  chat.open()
  events['session:loaded']()
  assert.equal(calls.at(-1)[1], 'chat:open')
  chat.update(profileFor('b@example.test'))
  assert.equal(calls.at(-1)[1], 'session:reset')
  events['session:loaded']()
  assert.equal(calls.at(-1)[1], 'chat:hide')
})
test('Slow chat load gets only the latest active account before opening', () => {
  const { chat, calls, events, stop } = supportFixture()
  chat.update(profileFor('old@example.test'))
  chat.update(profileFor('new@example.test'))
  chat.open()
  assert.ok(!calls.some(([type]) => type === 'set'))
  events['session:loaded']()
  assert.ok(!JSON.stringify(calls).includes('old@example.test'))
  assert.equal(calls.at(-1)[1], 'chat:open')
  assert.equal(
    Object.fromEntries(calls.find(([, key]) => key === 'session:data')[2][0])
      .Plan,
    '标准套餐',
  )
  chat.update(profileFor('new@example.test', '续费后套餐'))
  events['chat:opened']()
  assert.equal(
    Object.fromEntries(
      calls.filter(([, key]) => key === 'session:data').at(-1)[2][0],
    ).Plan,
    '续费后套餐',
  )
  stop()
  assert.deepEqual(events, {})
})
test('A resumed conversation, account switch and logout reset before sending new details', () => {
  const { chat, calls, events } = supportFixture('previous@example.test')
  chat.update(profileFor('a@example.test'))
  events['session:loaded']()
  assert.equal(calls.at(-1)[1], 'session:reset')
  assert.equal(calls.filter(([type]) => type === 'set').length, 0)
  events['session:loaded']()
  chat.update(profileFor('b@example.test'))
  assert.equal(calls.at(-1)[1], 'session:reset')
  events['session:loaded']()
  assert.deepEqual(
    calls
      .filter(([, key]) => key === 'user:email')
      .map(([, , [email]]) => email),
    ['a@example.test', 'b@example.test'],
  )
  chat.update(
    supportProfile(undefined, undefined, undefined, 'Demo', 'windows'),
  )
  assert.equal(calls.at(-1)[1], 'session:reset')
  events['session:loaded']()
  const guest = Object.fromEntries(
    calls.filter(([, key]) => key === 'session:data').at(-1)[2][0],
  )
  assert.equal(guest.auth_state, 'guest')
  assert.equal(guest.email, '')
  assert.ok(!('Plan' in guest))
})

test('区分用户和客服的消息，兼容旧工单字段', () => {
  assert.equal(messageIsMine({ is_me: false }), false)
  assert.equal(messageIsMine({ is_me: '0', is_admin: 0 }), false)
  assert.equal(messageIsMine({ is_me: true }), true)
  assert.equal(messageIsMine({ is_admin: '0' }), true)
  assert.equal(messageIsMine({ is_admin: 1 }), false)
})
test('客服已回复后可再留言，已关闭状态优先', () => {
  assert.equal(ticketState({ status: '1', reply_status: 1 }), '已关闭')
  assert.equal(ticketState({ status: 0, reply_status: 1 }), '客服已回复')
  assert.equal(ticketState({ status: 0, reply_status: '0' }), '等待回复')
  assert.equal(waitingForSupport('0', {}, [{ is_me: true }]), false)
  assert.equal(waitingForSupport(1, {}, [{ is_me: true }]), true)
  assert.equal(
    waitingForSupport(1, {}, [{ is_me: true }, { is_me: false }]),
    false,
  )
  assert.equal(waitingForSupport(1, { last_reply_from: 'user' }, []), true)
})

test('Provider name collisions use the configured source and group order', async () => {
  mock.order = ['Second', 'First']
  mock.sources = { Second: ['two'], First: ['one'] }
  mock.proxies = {
    GLOBAL: { name: 'GLOBAL', all: ['First', 'Second'] },
    First: { name: 'First', all: ['Hong Kong'] },
    Second: { name: 'Second', all: ['Hong Kong'] },
  }
  mock.providers = {
    one: { proxies: [{ name: 'Hong Kong', type: 'SS' }] },
    two: { proxies: [{ name: 'Hong Kong', type: 'Trojan' }] },
  }
  const { groups } = await calcuProxies()
  assert.deepEqual(
    groups.map((group) => [group.name, group.all[0].provider]),
    [
      ['Second', 'two'],
      ['First', 'one'],
    ],
  )
})

test('Large node lists yield to navigation and cancel in-progress work', async () => {
  const all = Array.from({ length: 15000 }, (_, i) => ({
    name: '香港 ' + i,
    type: 'SS',
  }))
  const controller = new AbortController()
  const indexing = indexNodes({ name: 'Main', all }, () => 1, controller.signal)
  controller.abort()
  assert.equal(await indexing, undefined)
  mock.proxies = { Main: { name: 'Main', all: all.map((n) => n.name) } }
  await assert.rejects(calcuProxies({ signal: controller.signal }), {
    name: 'AbortError',
  })
  let yielded = false
  setTimeout(() => {
    yielded = true
  }, 0)
  const rows = await indexNodes(
    { name: 'Main', all },
    () => 3,
    new AbortController().signal,
  )
  assert.ok(yielded)
  assert.equal(rows.length, 15000)
  assert.equal(rows.at(-1).node.name, '香港 14999')
})

const missing = {
  isAdminMode: false,
  isServiceOk: false,
  runningMode: 'Sidecar',
}
const installed = { ...missing, isServiceOk: true }
const running = { ...installed, runningMode: 'Service' }
function tunFixture(status) {
  const calls = []
  const tasks = {
    check: async () => status,
    install: async () => {
      calls.push('install')
      status = installed
    },
    restart: async () => {
      calls.push('restart')
      status = running
    },
    enable: async () => {
      calls.push('enable')
    },
    progress: () => {},
  }
  return { calls, tasks }
}

test('First use requires explicit installation consent and verifies the new service', async () => {
  assert.equal(tunAction(missing), 'install')
  const { tasks, calls } = tunFixture(missing)
  assert.equal(await prepareTun('restart', tasks), 'install')
  assert.deepEqual(calls, [])
  assert.equal(await prepareTun('install', tasks), 'ready')
  assert.deepEqual(calls, ['install', 'restart', 'enable'])
})

test('No repeated installation for a working service or administrator', async () => {
  for (const status of [running, { ...missing, isAdminMode: true }]) {
    assert.equal(tunAction(status), 'ready')
    const { tasks, calls } = tunFixture(status)
    await prepareTun('install', tasks)
    assert.deepEqual(calls, ['enable'])
  }
  const { tasks, calls } = tunFixture(installed)
  assert.equal(tunAction(installed), 'restart')
  await prepareTun('restart', tasks)
  assert.deepEqual(calls, ['restart', 'enable'])
})

test('Refused authorization and a stopped service never enable TUN', async () => {
  const { tasks, calls } = tunFixture(missing)
  await assert.rejects(
    prepareTun('install', {
      ...tasks,
      install: async () => {
        throw Error('cancel')
      },
    }),
    /cancel/,
  )
  assert.deepEqual(calls, [])
  await assert.rejects(
    prepareTun('install', { ...tasks, restart: async () => {} }),
    /服务未就绪/,
  )
  assert.deepEqual(calls, ['install'])
})

test('A delay check retries timeouts only, at most once, and ignores late replies', async () => {
  for (const first of [
    () => ({ delay: 0 }),
    () => ({ delay: 1000 }),
    () => new Promise(() => {}),
    () => Promise.reject(new Error('timed out')),
  ]) {
    let calls = 0
    const result = await measureDelay(
      async () => (++calls === 1 ? first() : { delay: 2 }),
      10,
    )
    assert.equal(result.delay, 2)
    assert.equal(calls, 2)
  }
  let count = 0
  await assert.rejects(
    measureDelay(async () => {
      count++
      throw Error('bad node')
    }, 10),
    /bad node/,
  )
  assert.equal(count, 1)
  count = 0
  await measureDelay(async () => {
    count++
    return { delay: 0 }
  }, 10)
  assert.equal(count, 2)
})

test('Profile reads preserve split Unicode and reject an oversized unannounced stream', async () => {
  const bytes = new TextEncoder().encode('香港')
  const data = new ReadableStream({
    start(c) {
      c.enqueue(bytes.slice(0, 2))
      c.enqueue(bytes.slice(2))
      c.close()
    },
  })
  assert.equal(await readProfileText(new Response(data)), '香港')
  let cancelled = false
  const oversized = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(8 * 1024 * 1024 + 1))
    },
    cancel() {
      cancelled = true
    },
  })
  await assert.rejects(readProfileText(new Response(oversized)), /8 MB/)
  assert.ok(cancelled)
})
