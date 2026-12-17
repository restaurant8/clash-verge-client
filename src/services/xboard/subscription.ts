import yaml from 'js-yaml'

import {
  createProfile,
  deleteProfile,
  enhanceProfiles,
  getProfiles,
  patchProfile,
  patchProfilesConfig,
  restartCore,
  saveProfileFile,
  startCore,
  stopCore,
} from '@/services/cmds'

import type { XboardApiClient } from './api'
import {
  clearSubscriptionSyncAt,
  readSubscriptionSyncAt,
  writeSubscriptionSyncAt,
} from './session'
import type { XboardRemoteConfig, XboardRecord } from './types'

const XBOARD_PROFILE_UID = 'xboard-subscription-profile'
const XBOARD_PROFILE_DESC = '由云端订阅服务生成，连接前会重新校验套餐和节点。'
const SUBSCRIPTION_SYNC_COOLDOWN_MS = 2 * 60 * 60 * 1000

// A user's own profile can have exactly the same name, URL or auto-update setting.
export const isManagedXboardProfile = (item: IProfileItem) =>
  item.uid === XBOARD_PROFILE_UID ||
  (item.type === 'local' && item.desc === XBOARD_PROFILE_DESC)

const numberValue = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

const subscribeExtra = (subscribeInfo?: XboardRecord) => ({
  upload: numberValue(subscribeInfo?.u),
  download: numberValue(subscribeInfo?.d),
  total: numberValue(subscribeInfo?.transfer_enable),
  expire: numberValue(subscribeInfo?.expired_at),
})

const buildProfileOption = (
  remoteConfig: XboardRemoteConfig,
  base?: IProfileOption,
): IProfileOption => ({
  ...base,
  with_proxy: true,
  self_proxy: false,
  user_agent: `${remoteConfig.custom_ua} clashmeta`,
  allow_auto_update: false,
})

type CheckSession = () => void

// A native command cannot be revoked once sent. Keep mutations (including
// logout cleanup) ordered, but never hold this queue during an HTTP download.
let mutations = Promise.resolve()

function runProfileMutation<T>(check: CheckSession, action: () => Promise<T>) {
  const task = mutations.then(async () => {
    check()
    const value = await action()
    check()
    return value
  })
  mutations = task.then(
    () => {},
    () => {},
  )
  return task
}

export const stopXboardCore = (check: CheckSession) =>
  runProfileMutation(check, stopCore)

const deleteManaged = async (
  items: IProfileItem[],
  check: CheckSession,
  keepUid?: string,
) => {
  let failed = false
  for (const item of items) {
    if (!item.uid || item.uid === keepUid || !isManagedXboardProfile(item)) {
      continue
    }
    check()
    try {
      await deleteProfile(item.uid)
    } catch {
      failed = true
    }
  }
  if (failed) throw new Error('部分本地账户线路清理失败，请重试')
}

export const clearManagedXboardProfiles = (
  check: CheckSession,
  beforeRemovingActive?: () => Promise<boolean>,
) =>
  runProfileMutation(check, async () => {
    clearSubscriptionSyncAt()
    const { items, current } = await getProfiles()
    check()
    if (
      beforeRemovingActive &&
      items?.some(
        (item) => item.uid === current && isManagedXboardProfile(item),
      ) &&
      !(await beforeRemovingActive())
    ) {
      throw new Error('请先关闭系统代理和网卡代理，再清理账户线路')
    }
    await deleteManaged(items ?? [], check)
  })

// Profile metadata is visible to offline mode and exports. Keep the token
// out of it, and never reuse a legacy unscoped cooldown.
const tokenFingerprint = async (token: string) => {
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(token),
    )
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
  } catch {
    return ''
  }
}

const cachedActiveProfile = async (fingerprint: string) => {
  const { items, current } = await getProfiles()
  if (!current) return
  const managed = (items ?? []).filter(isManagedXboardProfile)
  if (managed.length !== 1 || managed[0].uid !== current || managed[0].url)
    return
  const lastSync = readSubscriptionSyncAt(`${current}:${fingerprint}`)
  if (lastSync === null) return
  const age = Date.now() - lastSync
  if (age >= 0 && age < SUBSCRIPTION_SYNC_COOLDOWN_MS) return current
}

export const ensureXboardSubscriptionProfile = async (
  client: XboardApiClient,
  subscribeToken: string,
  remoteConfig: XboardRemoteConfig,
  subscribeInfo: XboardRecord | undefined,
  options: {
    check: CheckSession
    allowCached?: boolean
    restart?: boolean
  },
) => {
  const { check } = options
  check()
  if (!subscribeToken) throw new Error('未能获取订阅信息，请刷新账户')
  const fingerprint = await tokenFingerprint(subscribeToken)

  if (options.allowCached && fingerprint) {
    const cached = await runProfileMutation(check, () =>
      cachedActiveProfile(fingerprint),
    )
    if (cached) return cached
  }

  check()
  const yamlText = await client.subscribeYaml(subscribeToken)
  check()
  if (!yamlText.trim()) throw new Error('订阅接口返回空配置')
  const config = yaml.load(yamlText)
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('订阅接口返回无效配置')
  }

  return runProfileMutation(check, async () => {
    const { items, current } = await getProfiles()
    check()
    const managed = (items ?? []).filter(isManagedXboardProfile)
    const existing = managed.find((item) => item.uid === current) ?? managed[0]
    const profile = {
      type: 'local' as const,
      name: `${remoteConfig.APP_NAME} 订阅`,
      desc: XBOARD_PROFILE_DESC,
    }
    clearSubscriptionSyncAt()
    let target = existing
    if (existing?.uid) {
      const saved = await saveProfileFile(existing.uid, yamlText)
      check()
      if (!saved) throw new Error('订阅配置校验失败，未能保存线路')
    } else {
      const createdUid = await createProfile(
        { ...profile, option: buildProfileOption(remoteConfig) },
        yamlText,
      )
      check()
      const created = await getProfiles()
      check()
      const item = created.items?.find(
        (entry) => entry.uid === createdUid && isManagedXboardProfile(entry),
      )
      if (!item?.uid) throw new Error('无法识别新建的订阅配置')
      target = item
    }

    const { uid } = target
    await patchProfile(uid, {
      ...profile,
      uid,
      url: '', // Also erase the plaintext URL of a pre-2.5.9 managed profile.
      extra: subscribeExtra(subscribeInfo),
      option: buildProfileOption(remoteConfig, target.option),
    })
    check()
    if (!(await patchProfilesConfig({ current: uid }))) {
      throw new Error('订阅配置校验失败，未能切换线路')
    }
    check()
    if (!(await enhanceProfiles())) throw new Error('订阅配置生成失败')
    check()
    await deleteManaged(managed, check, uid)
    check()
    if (options.restart) {
      try {
        await restartCore()
      } catch {
        check()
        await startCore()
      }
      check()
    }
    if (fingerprint)
      writeSubscriptionSyncAt(Date.now(), `${uid}:${fingerprint}`)
    return uid
  })
}
