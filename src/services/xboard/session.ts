import { invoke } from '@tauri-apps/api/core'

import { isTauriRuntime } from '@/utils/tauri'

import type { XboardSession } from './types'

// Keep only a non-secret generation in web storage. Invalidate it synchronously
// before logout so a pending or failed keychain delete cannot resurrect a session.
const SESSION_KEY = 'xboard.session.v1'
const GENERATION = 'xboard.session.generation.v2'
const SUBSCRIPTION_SYNC_KEY = 'xboard.subscription.lastSyncedAt'
const nativeStore = () =>
  isTauriRuntime() && (OS_PLATFORM === 'darwin' || OS_PLATFORM === 'win32')
let writes: Promise<void> = Promise.resolve()
const enqueue = (action: () => Promise<void>) => {
  writes = writes.then(action).catch(() => {
    // A locked credential store must never result in a plaintext fallback.
    console.warn('[Xboard] 无法访问系统凭据库，下次启动可能需要重新登录')
  })
}
const valid = (value: unknown): XboardSession | null => {
  const data = value as XboardSession | undefined
  return data && typeof data.authData === 'string' && data.authData
    ? {
        ...data,
        subscribeToken:
          typeof data.subscribeToken === 'string' ? data.subscribeToken : '',
      }
    : null
}
export const readXboardSession = async (): Promise<XboardSession | null> => {
  if (typeof window === 'undefined') return null
  try {
    const storage = window.localStorage
    const old = storage.getItem(SESSION_KEY)
    if (old) {
      storage.removeItem(SESSION_KEY)
      const session = valid(JSON.parse(old))
      if (session && !storage.getItem(GENERATION)) {
        saveXboardSession(session)
        return session
      }
    }
    const generation = storage.getItem(GENERATION)
    if (!nativeStore() || !generation) return null
    await writes
    const raw = await invoke<string | null>('desktop_session', {
      operation: 'read',
    })
    if (!raw || storage.getItem(GENERATION) !== generation) return null
    const stored = JSON.parse(raw)
    return stored.generation === generation ? valid(stored.session) : null
  } catch {
    return null
  }
}
export const saveXboardSession = (session: XboardSession) => {
  if (!nativeStore()) return
  try {
    const storage = window.localStorage
    const generation = crypto.randomUUID()
    const save = JSON.stringify({ generation, session })
    storage.removeItem(SESSION_KEY)
    storage.setItem(GENERATION, generation)
    enqueue(async () => {
      if (storage.getItem(GENERATION) === generation)
        await invoke('desktop_session', { operation: { save } })
    })
  } catch {
    console.warn('[Xboard] 无法保存登录状态')
  }
}
export const readSubscriptionSyncAt = (uid: string): number | null => {
  try {
    const raw = window.localStorage.getItem(SUBSCRIPTION_SYNC_KEY)
    if (!raw || !uid) return null
    const cache = JSON.parse(raw)
    return cache?.uid === uid &&
      Number.isFinite(cache.timestamp) &&
      cache.timestamp <= Date.now()
      ? cache.timestamp
      : null
  } catch {
    return null
  }
}
export const writeSubscriptionSyncAt = (timestamp: number, uid: string) => {
  try {
    if (uid)
      window.localStorage.setItem(
        SUBSCRIPTION_SYNC_KEY,
        JSON.stringify({ timestamp, uid }),
      )
  } catch {
    /* optional cache */
  }
}
export const clearSubscriptionSyncAt = () => {
  try {
    window.localStorage.removeItem(SUBSCRIPTION_SYNC_KEY)
  } catch {
    /* optional cache */
  }
}
export const clearXboardSession = () => {
  try {
    window.localStorage.removeItem(SESSION_KEY)
    window.localStorage.removeItem(GENERATION)
  } catch {
    /* still clear the native entry below */
  }
  clearSubscriptionSyncAt()
  if (nativeStore())
    enqueue(async () => {
      await invoke('desktop_session', { operation: 'clear' })
    })
}

const OFFLINE_MODE_KEY = 'xboard.offlineMode.v1'

/** 离线模式：不登录账号，直接使用本地订阅（原版订阅模式）。 */
export const readOfflineMode = (): boolean => {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(OFFLINE_MODE_KEY) === '1'
  } catch {
    return false
  }
}

export const saveOfflineMode = (enabled: boolean) => {
  if (typeof window === 'undefined') return
  try {
    if (enabled) {
      window.localStorage.setItem(OFFLINE_MODE_KEY, '1')
    } else {
      window.localStorage.removeItem(OFFLINE_MODE_KEY)
    }
  } catch {
    // ignore storage failures (e.g. private mode quota)
  }
}
