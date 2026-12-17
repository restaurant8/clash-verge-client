import { invoke } from '@tauri-apps/api/core'

import { isTauriRuntime } from '@/utils/tauri'

const STORAGE_KEY = 'muacloud.remembered-login.v1'
const KEY_STORAGE_KEY = 'muacloud.remembered-login-key.v1'

export interface RememberedLogin {
  email: string
  password: string
}

export const supportsRememberedLogin = () =>
  isTauriRuntime() && (OS_PLATFORM === 'darwin' || OS_PLATFORM === 'win32')

const removeLegacyLogin = () => {
  localStorage.removeItem(STORAGE_KEY)
  localStorage.removeItem(KEY_STORAGE_KEY)
}

const parseLogin = (value: string): RememberedLogin => {
  const { email, password } = JSON.parse(value)
  if (
    typeof email !== 'string' ||
    !email.trim() ||
    typeof password !== 'string' ||
    !password
  ) {
    throw new Error('Invalid saved login')
  }
  return { email: email.trim(), password }
}

// Read-only compatibility with v1. Never create another browser storage key.
const readLegacyLogin = async () => {
  const value = localStorage.getItem(STORAGE_KEY)
  const rawKey = localStorage.getItem(KEY_STORAGE_KEY)
  if (!value || !rawKey) return null
  const payload = JSON.parse(value)
  if (payload.version !== 1 || !payload.iv || !payload.data) return null
  const decode = (input: string) =>
    Uint8Array.from(atob(input), (char) => char.charCodeAt(0))
  const key = await crypto.subtle.importKey(
    'raw',
    decode(rawKey),
    'AES-GCM',
    false,
    ['decrypt'],
  )
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(payload.iv) },
    key,
    decode(payload.data),
  )
  return parseLogin(new TextDecoder().decode(bytes))
}

// Serialize migration, checkbox changes and login completion so a delayed write
// cannot restore a password after the user has unchecked "remember".
let queue = Promise.resolve()
function run<T>(action: () => Promise<T>) {
  const task = queue.then(action)
  queue = task.then(
    () => {},
    () => {},
  )
  return task
}

const store = async (login: RememberedLogin) => {
  await invoke('remembered_login', {
    operation: { save: JSON.stringify(login) },
  })
  removeLegacyLogin()
}

export const clearRememberedLogin = () =>
  run(async () => {
    removeLegacyLogin()
    if (supportsRememberedLogin()) {
      await invoke('remembered_login', { operation: 'clear' })
    }
  })

export const saveRememberedLogin = (email: string, password: string) => {
  if (!email.trim() || !password) return clearRememberedLogin()
  return run(async () => {
    if (!supportsRememberedLogin())
      throw new Error('Credential store unavailable')
    await store({ email: email.trim(), password })
  })
}

export const readRememberedLogin = () =>
  run(async () => {
    if (!supportsRememberedLogin()) return null
    const saved = await invoke<string | null>('remembered_login', {
      operation: 'read',
    })
    if (saved) {
      const login = parseLogin(saved)
      removeLegacyLogin()
      return login
    }
    const legacy = await readLegacyLogin()
    if (legacy) await store(legacy)
    return legacy
  })
