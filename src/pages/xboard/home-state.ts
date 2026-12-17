import type { XboardAccountSnapshot } from '@/services/xboard/types'

type HomeAccount = Pick<
  XboardAccountSnapshot,
  'subscribeInfo' | 'userInfo' | 'servers'
> & {
  accountHydrated: boolean
  lastError?: string
}

// Local data only determines the next action. A connection always validates with XBoard.
export function getHomeState(account: HomeAccount, now = Date.now()) {
  const {
    subscribeInfo: sub,
    userInfo,
    servers,
    accountHydrated,
    lastError,
  } = account
  const total = Number(sub?.transfer_enable) || 0
  const used = (Number(sub?.u) || 0) + (Number(sub?.d) || 0)
  const expiration = Number(sub?.expired_at) || 0
  const expired =
    expiration > 0 &&
    (expiration > 1e10 ? expiration : expiration * 1000) <= now
  const planId = sub?.plan_id ?? sub?.plan?.id ?? userInfo?.plan_id
  const hasPlan = Boolean(Number(planId) || sub?.plan?.name)
  const knownEmpty =
    !hasPlan &&
    (sub?.plan_id !== undefined ||
      sub?.plan === null ||
      userInfo?.plan_id !== undefined)

  const status = () => {
    if (!accountHydrated) return lastError ? 'retry' : 'sync'
    if (servers.length) return 'ready'
    if (sub?.error || !sub) return 'retry'
    if (expired) return 'expired'
    if (total > 0 && used >= total) return 'exhausted'
    if (knownEmpty) return 'empty'
    return 'retry'
  }
  return { status: status(), hasPlan, used, total, expiration } as const
}

export function getHomeProxyState(
  system: boolean,
  tunRequested: boolean,
  tunAvailable: boolean,
) {
  const tun = tunRequested && tunAvailable
  return {
    active: system || tun,
    hint: tun
      ? '正在使用网卡代理，切换线路无需断开'
      : system
        ? '正在使用系统代理，切换线路无需断开'
        : '',
    guidance: tunAvailable
      ? '日常上网推荐系统代理。如果无法上网，可以改用网卡代理。开启一项会自动关闭另一项。'
      : '两种代理只能开启一项。要使用网卡代理，请先点击扳手图标安装服务。',
  }
}
