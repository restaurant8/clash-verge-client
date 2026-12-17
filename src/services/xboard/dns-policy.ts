import { invoke } from '@tauri-apps/api/core'

import { isTauriRuntime } from '@/utils/tauri'

/** mihomo `dns.nameserver-policy` 的值:单个上游或上游列表。 */
export type XboardNameserverPolicy = Record<string, string | string[]>

// React effects may publish a cached value and a freshly fetched value almost
// simultaneously. Keep writes ordered so an older request cannot finish last
// and overwrite the newest remote policy.
let policyWriteQueue: Promise<boolean> = Promise.resolve(false)

// Missing / blank config is the app's startup default. Only an explicit
// empty object clears an existing policy. Reject partial or malformed data as
// a whole to avoid silently dropping rules from the last working policy.
export const parseNameserverPolicy = (
  raw: unknown,
): XboardNameserverPolicy | null => {
  let entries: [string, unknown][]
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return null
    if (text.startsWith('{')) {
      try {
        return parseNameserverPolicy(JSON.parse(text))
      } catch {
        return null
      }
    }
    entries = []
    for (const part of text.split(/[;\n]/)) {
      if (!part.trim()) continue
      const index = part.indexOf('=')
      if (index <= 0) return null
      entries.push([part.slice(0, index), part.slice(index + 1)])
    }
    if (!entries.length) return null
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    entries = Object.entries(raw)
  } else {
    return null
  }

  const policy: XboardNameserverPolicy = Object.create(null)
  for (const [domain, value] of entries) {
    const key = domain.trim()
    const values = Array.isArray(value) ? value : [value]
    if (!key || !values.length || values.some((v) => typeof v !== 'string')) {
      return null
    }
    const servers = values
      .join(',')
      .split(',')
      .map((item) => item.trim())
    if (servers.some((server) => !server)) return null
    policy[key] = servers.length === 1 ? servers[0] : servers
  }
  return policy
}

/**
 * 把远程 policy 落盘到内核配置生成流程。优先级高于 DNS 设置页与手动覆写:
 * 后端在所有覆写之后才合并这份 policy。返回内容是否发生了变化。
 */
export const pushNameserverPolicy = async (raw: unknown): Promise<boolean> => {
  if (!isTauriRuntime()) return false

  const policy = parseNameserverPolicy(raw)
  if (!policy) {
    if (raw) console.warn('[Xboard] invalid DNS policy ignored')
    return false
  }
  const write = policyWriteQueue.then(() =>
    invoke<boolean>('save_remote_dns_policy', { policy }),
  )
  policyWriteQueue = write.catch((error) => {
    console.warn('[Xboard] failed to apply remote dns policy', error)
    return false
  })
  return policyWriteQueue
}
