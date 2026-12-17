import { Channel, invoke } from '@tauri-apps/api/core'

import type { DesktopRelease, UpdateProgress } from './xboard/update'

const LAST_CHECK_KEY = 'last_check_update'
const CHECKED_EVENT = 'muacloud-update-checked'

export const readLastCheckTime = () => {
  try {
    return Number(localStorage.getItem(LAST_CHECK_KEY)) || null
  } catch {
    return null
  }
}

export const subscribeToChecks = (listener: () => void) => {
  window.addEventListener(CHECKED_EVENT, listener)
  return () => window.removeEventListener(CHECKED_EVENT, listener)
}

export const checkDesktopUpdate = async () => {
  const release = await invoke<DesktopRelease | null>('check_desktop_update')
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()))
    window.dispatchEvent(new Event(CHECKED_EVENT))
  } catch {
    // The update remains usable if local browser storage is unavailable.
  }
  return release
}

export const installDesktopUpdate = (
  version: string,
  report: (progress: UpdateProgress) => void,
) => {
  const onProgress = new Channel<UpdateProgress>()
  onProgress.onmessage = report
  return invoke<void>('install_desktop_update', { version, onProgress })
}
