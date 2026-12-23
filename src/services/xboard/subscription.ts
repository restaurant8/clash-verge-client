import {
  createProfile,
  getProfiles,
  patchProfile,
  patchProfilesConfig,
  readProfileFile,
  saveProfileFile,
} from '@/services/cmds'

import type { XboardApiClient } from './api'
import type { XboardRemoteConfig, XboardRecord } from './types'

const XBOARD_PROFILE_UID = 'xboard-subscription-profile'
const XBOARD_PROFILE_DESC = '由云端订阅服务生成，连接前会重新校验套餐和节点。'

// Only these native errors are safe to surface. Other failures can contain
// a private file path, account URL or server response.
export function managedProfileMessage(error: unknown) {
  switch (error) {
    case 'managed_profile_read_failed':
      return '无法读取本地节点文件，请检查文件是否被占用或缺少访问权限'
    case 'managed_profile_backup_failed':
      return '无法备份损坏的节点文件，已保留原文件，请检查写入权限和磁盘空间'
    case 'managed_profile_write_failed':
      return '无法保存节点文件，请检查文件占用、写入权限和磁盘空间'
  }
}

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

const isManaged = (item: IProfileItem) =>
  item.uid === XBOARD_PROFILE_UID || item.desc === XBOARD_PROFILE_DESC

const extractProfileSubscribeToken = (url?: string) => {
  if (!url) return ''

  try {
    const parsed = new URL(url)
    const queryToken = parsed.searchParams.get('token')
    if (queryToken) return queryToken

    const lastPathSegment = parsed.pathname.split('/').filter(Boolean).at(-1)
    return lastPathSegment ? decodeURIComponent(lastPathSegment) : ''
  } catch {
    return ''
  }
}

export const getActiveSubscriptionToken = async () => {
  const profiles = await getProfiles()
  const active = profiles.items?.find((item) => item.uid === profiles.current)
  return active && isManaged(active)
    ? extractProfileSubscribeToken(active.url)
    : ''
}

export const ensureXboardSubscriptionProfile = async (
  client: XboardApiClient,
  subscribeToken: string,
  remoteConfig: XboardRemoteConfig,
  subscribeInfo?: XboardRecord,
  isCurrent = () => true,
) => {
  const yamlText = await client.subscribeYaml(subscribeToken)

  if (typeof yamlText !== 'string' || !yamlText.trim()) {
    throw new Error('订阅接口返回空配置')
  }

  if (yamlText.trimStart().startsWith('<')) {
    throw new Error('订阅内容格式错误')
  }

  // The desktop core validates the file and restores the previous contents on failure.
  // Avoid parsing a potentially multi-megabyte YAML twice on the UI thread.
  if (!isCurrent()) throw new Error('账户已切换')

  const profileName = `${remoteConfig.APP_NAME} 订阅`
  const subscribeUrl = client.webSubscribeUrl(
    remoteConfig.subscribe_path,
    subscribeToken,
  )
  const profiles = await getProfiles()
  const items = profiles.items ?? []
  const managed = items.filter(isManaged)
  const existing =
    managed.find(
      (item) => item.uid === profiles.current && item.url === subscribeUrl,
    ) ??
    managed.find((item) => item.url === subscribeUrl) ??
    managed.find(
      (item) => extractProfileSubscribeToken(item.url) === subscribeToken,
    )
  if (!isCurrent()) throw new Error('账户已切换')

  const buildPatch = (
    uid: string,
    baseOption?: IProfileOption,
  ): Partial<IProfileItem> => ({
    uid,
    type: 'local',
    name: profileName,
    desc: XBOARD_PROFILE_DESC,
    url: subscribeUrl,
    extra: subscribeExtra(subscribeInfo),
    option: buildProfileOption(remoteConfig, baseOption),
  })

  let uid = existing?.uid
  if (existing && uid) {
    // Only managed updates can repair a damaged file. A locked or unreadable
    // file must stop the update, never masquerade as an empty profile.
    const previous = await readProfileFile(uid, true)
    if (!isCurrent()) throw new Error('账户已切换')
    if (
      previous !== yamlText &&
      !(await saveProfileFile(uid, yamlText, true))
    ) {
      throw new Error('订阅校验未通过，本次更新未生效')
    }
    if (!isCurrent()) throw new Error('账户已切换')
    await patchProfile(uid, buildPatch(uid, existing.option))
  } else {
    uid = await createProfile(
      {
        type: 'local',
        name: profileName,
        desc: XBOARD_PROFILE_DESC,
        option: buildProfileOption(remoteConfig),
      },
      yamlText,
    )
    if (!uid) throw new Error('未能创建订阅配置')
    if (!isCurrent()) throw new Error('账户已切换')
    await patchProfile(uid, buildPatch(uid))
  }

  if (!isCurrent()) throw new Error('账户已切换')
  // Saving the active profile already validates and hot-reloads it. Switching
  // profiles also does a full validation, so do it only on an actual switch.
  if (
    profiles.current !== uid &&
    !(await patchProfilesConfig({ current: uid }))
  ) {
    throw new Error('无法应用新订阅，请稍后重试')
  }
  return uid
}
