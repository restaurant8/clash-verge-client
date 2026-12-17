import type { XboardRemoteConfig } from './types'

export const XBOARD_CHECK_UPDATE_EVENT = 'muacloud-check-update'

export interface DesktopRelease {
  version: string
  notes: string
  portable: boolean
}

export interface UpdateProgress {
  stage: 'downloading' | 'verifying' | 'installing'
  downloaded: number
  total: number | null
}

interface DownloadOption {
  label: string
  url: string
}

export interface UpdateOffer extends DesktopRelease {
  forceUpdate: boolean
  canInstall: boolean
  downloads: DownloadOption[]
}

export const requestUpdateCheck = () => {
  window.dispatchEvent(new Event(XBOARD_CHECK_UPDATE_EVENT))
}

// Accept the two-part versions used by older XBoard configs. Build metadata
// never changes version precedence, and a prerelease precedes the final build.
const parseVersion = (input: string) => {
  const match =
    /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i.exec(
      input.trim(),
    )
  if (!match) return null
  const pre = match[4]?.split('.') ?? []
  if (pre.some((id) => /^0\d+$/.test(id))) return null
  return { main: [match[1], match[2], match[3] ?? '0'], pre }
}

export const compareVersions = (a: string, b: string): number | null => {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return null
  const compareNumeric = (x: string, y: string) =>
    x.length - y.length || (x === y ? 0 : x > y ? 1 : -1)
  for (let i = 0; i < 3; i++) {
    const order = compareNumeric(left.main[i], right.main[i])
    if (order) return order
  }
  if (!left.pre.length || !right.pre.length)
    return right.pre.length - left.pre.length
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) return compareNumeric(x, y)
    if (xn !== yn) return xn ? -1 : 1
    return x > y ? 1 : -1
  }
  return left.pre.length - right.pre.length
}

const secureUrl = (...choices: unknown[]) => {
  for (const value of choices) {
    if (typeof value !== 'string' || !/^https:\/\//i.test(value.trim()))
      continue
    try {
      const url = new URL(value.trim())
      if (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        url.hostname
      )
        return url.href
    } catch {
      // An invalid mirror must not hide another valid download.
    }
  }
  return ''
}

const macDownloads = (config: XboardRemoteConfig) => {
  const arm = secureUrl(
    config.macos_arm64_download_url,
    config.macos_aarch64_download_url,
    config.macos_apple_silicon_download_url,
  )
  const intel = secureUrl(
    config.macos_intel_download_url,
    config.macos_x64_download_url,
    config.macos_x86_64_download_url,
  )
  const fallback = secureUrl(
    config.macos_download_url,
    config.latest_client_url,
  )
  const options = new Map<string, string>()
  // Some deployed XBoard configs exchanged the Apple and Intel fields.
  // Only inspect the final filename, not hostnames, folders or query strings.
  for (const [url, hint] of [
    [arm, 'arm'],
    [intel, 'intel'],
    [fallback, 'any'],
  ]) {
    if (!url || (hint === 'any' && options.size === 2)) continue
    let filename = new URL(url).pathname.split('/').pop() ?? ''
    try {
      filename = decodeURIComponent(filename)
    } catch {
      continue
    }
    const arch =
      /(?:^|[^a-z0-9])(?:arm64|aarch64|apple[-_ ]?silicon)(?:[^a-z0-9]|$)/i.test(
        filename,
      )
        ? 'arm'
        : /(?:^|[^a-z0-9])(?:x64|x86[-_]64|amd64|intel)(?:[^a-z0-9]|$)/i.test(
              filename,
            )
          ? 'intel'
          : hint
    if (
      (arch === 'any' && options.size) ||
      options.has(arch) ||
      [...options.values()].includes(url)
    )
      continue
    options.set(arch, url)
  }
  const downloads: DownloadOption[] = []
  for (const [arch, label] of [
    ['arm', 'Apple 芯片（M 系列）'],
    ['intel', 'Intel 芯片'],
    ['any', '手动下载'],
  ]) {
    const url = options.get(arch)
    if (url) downloads.push({ label, url })
  }
  return downloads
}

export const resolveClientUpdate = (
  config: XboardRemoteConfig,
  currentVersion: string,
  platform: string,
): UpdateOffer | null => {
  if (platform !== 'windows' && platform !== 'macos') return null
  const version =
    config[`${platform}_version`]?.trim() || config.version?.trim()
  if (!version || (compareVersions(version, currentVersion) ?? 0) <= 0)
    return null
  const forceUpdate =
    config[`${platform}_force_update`] ?? config.force_update ?? false
  const winUrl = secureUrl(
    config.windows_download_url,
    config.latest_client_url,
  )
  const downloads =
    platform === 'macos'
      ? macDownloads(config)
      : winUrl
        ? [{ label: '手动下载', url: winUrl }]
        : []
  return {
    version: version.replace(/^v/i, ''),
    notes:
      config[`${platform}_update_notes`]?.trim() ||
      config.update_notes?.trim() ||
      '',
    forceUpdate,
    portable: false,
    canInstall: false,
    downloads,
  }
}

// XBoard provides policy and manual links only. An in-app install must use
// exactly the version returned by the native updater for this platform.
export const resolveUpdateOffer = (
  native: DesktopRelease | null,
  legacy: UpdateOffer | null,
  currentVersion: string,
): UpdateOffer | null => {
  if (!native || (compareVersions(native.version, currentVersion) ?? 0) <= 0)
    return legacy
  const order = legacy ? compareVersions(native.version, legacy.version) : null
  if (legacy?.forceUpdate && (order === null || order < 0)) return legacy
  const sameVersion = legacy && order === 0 ? legacy : null
  return {
    ...native,
    notes: native.notes?.trim() || sameVersion?.notes || '',
    forceUpdate: Boolean(legacy?.forceUpdate),
    canInstall: !native.portable,
    downloads: sameVersion?.downloads ?? [],
  }
}
