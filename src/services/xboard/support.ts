import dayjs from 'dayjs'

import type { XboardRecord, XboardResolvedConfig } from './types'

export const supportSite = (remote: XboardResolvedConfig) =>
  String(
    remote.remoteConfig.crisp_id ||
      remote.bootstrap?.remote_config?.crisp_id ||
      remote.bootstrap?.support?.crisp_id ||
      '',
  ).trim()

const number = (value: unknown) =>
  value == null || value === '' || !Number.isFinite(Number(value))
    ? undefined
    : Number(value)

function traffic(bytes: number) {
  let value = bytes / 1024
  for (const unit of ['KB', 'MB', 'GB', 'TB']) {
    if (value < 1024 || unit === 'TB') return value.toFixed(2) + ' ' + unit
    value /= 1024
  }
  return ''
}

// Keep the website's field names, units and local time. Never spread the
// account object into third-party data; it also contains subscription secrets.
export function supportProfile(
  email: string | undefined,
  user: XboardRecord | undefined,
  subscription: XboardRecord | undefined,
  appName: string,
  system: string,
) {
  const address =
    [user?.email, user?.user?.email, subscription?.email, email]
      .find(
        (value): value is string =>
          typeof value === 'string' && /^[^\s@]+@[^\s@]+$/.test(value.trim()),
      )
      ?.trim() ?? ''
  const data: Record<string, string> = {
    email: address,
    client_name: appName,
    client_type: system + '_client',
    auth_state: address ? 'signed_in' : 'guest',
    system_type: system,
  }
  if (address) {
    const balance = number(user?.balance ?? user?.user?.balance)
    if (balance !== undefined) data.Balance = String(balance / 100)
    const plan = subscription?.plan?.name ?? user?.plan?.name
    if (typeof plan === 'string') data.Plan = plan
    else if (subscription?.plan_id === null) data.Plan = ''
    const expiry =
      subscription && 'expired_at' in subscription
        ? subscription.expired_at
        : user?.expired_at
    const stamp = number(expiry)
    if (expiry !== undefined) {
      const date =
        stamp && stamp > 0 ? dayjs(stamp < 1e10 ? stamp * 1000 : stamp) : null
      data.ExpireTime = date?.isValid()
        ? date.format('YYYY-MM-DD HH:mm:ss')
        : ''
    }
    const usedUp = number(subscription?.u)
    const usedDown = number(subscription?.d)
    if (usedUp !== undefined && usedDown !== undefined)
      data.UsedTraffic = traffic(usedUp + usedDown)
    const total = number(subscription?.transfer_enable ?? user?.transfer_enable)
    if (total !== undefined) data.AllTraffic = traffic(total)
  }
  return { email: address, data }
}

export type Crisp = {
  push(command: unknown[]): unknown
  get?(key: string): unknown
}

// Keep only the latest identity while Crisp is loading or resetting. A queued
// command containing an old account must never run in a new conversation.
export function createSupportChat(sdk: () => Crisp, onOpen: () => void) {
  let profile: ReturnType<typeof supportProfile> | undefined
  let ready = false
  let opening = false
  let opened = false
  let launcherVisible = true
  let previous = ''
  const push = (...command: unknown[]) => {
    try {
      sdk().push(command)
    } catch {
      // A widget or data validation failure must not break app navigation.
      console.warn('[Crisp] 客服操作未完成', command[1])
    }
  }
  const updateVisibility = () => {
    if (!ready || !profile) return
    push('do', launcherVisible || opening || opened ? 'chat:show' : 'chat:hide')
  }
  const sync = () => {
    if (!ready || !profile) return
    const { email, data } = profile
    if (previous && previous.toLowerCase() !== email.toLowerCase()) {
      ready = false
      opened = false
      previous = ''
      push('do', 'chat:close')
      push('do', 'chat:hide')
      push('do', 'session:reset')
      return
    }
    previous = email
    if (email) {
      push('set', 'user:email', [email])
      push('set', 'user:nickname', [email])
    }
    push('set', 'session:data', [Object.entries(data)])
    updateVisibility()
    if (opening) {
      opening = false
      opened = true
      push('do', 'chat:open')
    }
  }
  const loaded = () => {
    previous = String(sdk().get?.('user:email') || '').trim()
    ready = true
    sync()
  }
  return {
    listen() {
      push('do', 'chat:hide')
      push('on', 'session:loaded', loaded)
      push('on', 'chat:opened', () => {
        if (!launcherVisible && !opened && !opening) {
          push('do', 'chat:hide')
          return
        }
        opened = true
        sync()
        if (ready) onOpen()
      })
      push('on', 'chat:closed', () => {
        if (!opened) return
        opened = false
        if (!launcherVisible) updateVisibility()
      })
      if (sdk().get?.('session:identifier')) loaded()
      return () => {
        ready = false
        opening = false
        opened = false
        push('off', 'session:loaded')
        push('off', 'chat:opened')
        push('off', 'chat:closed')
        push('do', 'chat:hide')
      }
    },
    setLauncherVisible(visible: boolean) {
      launcherVisible = visible
      updateVisibility()
    },
    update(next: ReturnType<typeof supportProfile>) {
      if (profile && next.email !== profile.email && profile.email)
        opening = false
      profile = next
      sync()
    },
    open() {
      opening = true
      sync()
    },
  }
}

export const OPEN_CHAT = 'muacloud:open-support'
export const openOnlineSupport = () =>
  window.dispatchEvent(new Event(OPEN_CHAT))
