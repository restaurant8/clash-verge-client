// Node 24. Use real subscription/session code with in-memory native profiles.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { afterEach, beforeEach, test } from 'node:test'

const config = { APP_NAME: 'Demo', custom_ua: 'demo' }
const own = {
  uid: 'personal',
  type: 'local',
  name: 'Demo 订阅',
  option: { allow_auto_update: false },
  file: 'personal.yaml',
}
const remote = {
  uid: 'manual-import',
  type: 'remote',
  url: 'https://example.invalid/subscription/demo-A',
}
const managed = {
  uid: 'managed',
  type: 'local',
  desc: '由云端订阅服务生成，连接前会重新校验套餐和节点。',
  url: remote.url,
}
const commands = [
  'createProfile',
  'deleteProfile',
  'enhanceProfiles',
  'getProfiles',
  'patchProfile',
  'patchProfilesConfig',
  'restartCore',
  'saveProfileFile',
  'startCore',
  'stopCore',
]
const stubs = commands
  .map(
    (name) =>
      `export const ${name} = (...args) => globalThis.testProfiles.${name}(...args)`,
  )
  .join('\n')
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/services/cmds') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent(stubs),
      }
    }
    if (specifier === '@/utils/tauri' || specifier === './session') {
      const path =
        specifier === './session' ? 'services/xboard/session' : 'utils/tauri'
      return {
        shortCircuit: true,
        url: new URL(`../src/${path}.ts`, import.meta.url).href,
      }
    }
    return next(specifier, context)
  },
})
const {
  clearManagedXboardProfiles,
  ensureXboardSubscriptionProfile,
  isManagedXboardProfile,
} = await import('../src/services/xboard/subscription.ts')
hooks.deregister()

let profiles, calls, storage
const client = {
  async subscribeYaml(token) {
    calls.push(['download', token])
    return 'proxies: [' + token + ']'
  },
}
const check = () => {}
const sync = (token, options = {}, api = client) =>
  ensureXboardSubscriptionProfile(api, token, config, {}, { check, ...options })

beforeEach(() => {
  calls = []
  storage = new Map()
  profiles = { current: own.uid, items: structuredClone([own, remote]) }
  globalThis.window = {
    localStorage: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  }
  globalThis.testProfiles = {
    getProfiles: async () => structuredClone(profiles),
    async createProfile(profile, file) {
      calls.push(['create', file])
      profiles.items.push({ ...profile, uid: 'new', file })
      return 'new'
    },
    async saveProfileFile(uid, file) {
      calls.push(['save', uid])
      profiles.items.find((item) => item.uid === uid).file = file
      return true
    },
    async patchProfile(uid, profile) {
      calls.push(['patch', uid])
      Object.assign(
        profiles.items.find((item) => item.uid === uid),
        profile,
      )
    },
    async patchProfilesConfig({ current }) {
      calls.push(['activate', current])
      profiles.current = current
      return true
    },
    async enhanceProfiles() {
      calls.push(['enhance'])
      return true
    },
    async deleteProfile(uid) {
      calls.push(['delete', uid])
      profiles.items = profiles.items.filter((item) => item.uid !== uid)
      if (profiles.current === uid) profiles.current = profiles.items[0]?.uid
    },
  }
})
afterEach(() => {
  delete globalThis.window
  delete globalThis.testProfiles
})

test('late download cannot replace the new account’s profile or cooldown', async () => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  let active = true
  const old = sync(
    'demo-A',
    {
      check: () => {
        if (!active) throw Error('stale')
      },
    },
    {
      subscribeYaml: () => {
        entered.resolve()
        return release.promise
      },
    },
  )
  await entered.promise
  active = false
  await clearManagedXboardProfiles(check)
  await sync('demo-B')
  const before = structuredClone({ profiles, storage, calls })
  release.resolve('proxies: [demo-A]')
  await assert.rejects(old, /stale/)
  assert.deepEqual({ profiles, storage, calls }, before)
})

test('logout waits for the already-sent save and cancels all subsequent writes', async () => {
  profiles.items.push(structuredClone(managed))
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  globalThis.testProfiles.saveProfileFile = () => {
    entered.resolve()
    return release.promise
  }
  let active = true
  const old = sync('demo-A', {
    check: () => {
      if (!active) throw Error('stale')
    },
  })
  await entered.promise
  active = false
  const cleanup = clearManagedXboardProfiles(check)
  release.resolve(true)
  await assert.rejects(old, /stale/)
  await cleanup
  assert.deepEqual(calls, [
    ['download', 'demo-A'],
    ['delete', 'managed'],
  ])
  assert.deepEqual(profiles.items, [own, remote])
  assert.equal(storage.size, 0)
})

test('native save returning false stops metadata, activation and restart', async () => {
  profiles.items.push(structuredClone(managed))
  globalThis.testProfiles.saveProfileFile = async () => false
  await assert.rejects(sync('demo-A', { restart: true }), /校验失败/)
  assert.deepEqual(calls, [['download', 'demo-A']])
  assert.equal(storage.size, 0)
})

test('matching name or URL never confers ownership, and logout keeps manual imports', async () => {
  assert.equal(isManagedXboardProfile(own), false)
  assert.equal(isManagedXboardProfile(remote), false)
  assert.equal(await sync('demo-A'), 'new')
  assert.equal(profiles.items[2].url, '')
  assert.deepEqual(profiles.items.slice(0, 2), [own, remote])
  assert.doesNotMatch(JSON.stringify([...storage]), /demo-A/)
  await clearManagedXboardProfiles(check)
  assert.deepEqual(profiles.items, [own, remote])
  assert.equal(storage.size, 0)
})

test('only the current generated profile and freshly verified token may skip download', async () => {
  const startup = { allowCached: true }
  await sync('demo-A')
  await sync('demo-A', startup)
  await sync('demo-B', startup)
  profiles.current = own.uid
  await sync('demo-B', startup)
  await sync('demo-B')
  assert.deepEqual(
    calls.filter(([kind]) => kind === 'download').map(([, token]) => token),
    ['demo-A', 'demo-B', 'demo-B', 'demo-B'],
  )
})
