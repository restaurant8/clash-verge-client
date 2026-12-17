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
  const needsTunReset = tunRequested && !tunAvailable
  return {
    active: system || tun,
    needsTunReset,
    help: tun
      ? '如果使用网卡代理后没有网络，请在「高级设置」中打开「系统代理」。网卡代理会自动关闭。'
      : !tunAvailable
        ? '网卡代理服务不可用。请使用系统代理，或在「高级设置」中点击扳手图标安装服务。'
        : '如果开启代理后没有网络，请点击首页右上角的「高级设置」，打开「网卡代理」。系统代理会自动关闭。',
    hint: tun
      ? '正在使用网卡代理，切换线路无需断开'
      : system
        ? '正在使用系统代理，切换线路无需断开'
        : '',
    guidance: tunAvailable
      ? '日常上网推荐系统代理。如果无法上网，可以改用网卡代理。开启一项会自动关闭另一项。'
      : needsTunReset && !system
        ? '网卡代理已开启，但服务不可用。请关闭网卡代理或切换到系统代理。点击扳手图标可安装服务。'
        : '两种代理只能开启一项。要使用网卡代理，请先点击扳手图标安装服务。',
  }
}

// Never display a transport error verbatim. Native errors can contain a
// subscription URL, credentials or an internal file path.
export function getHomeRetryHint(error?: string) {
  if (!error) return '请检查网络后重新获取线路'
  if (/超时|timeout|timed out/i.test(error)) return '请求超时，请检查网络后重试'
  if (/获取线路失败|线路信息不完整/.test(error))
    return '获取线路失败，请检查网络后重试'
  if (/订阅信息|订阅配置/.test(error)) return '订阅加载失败，请重新同步账户'
  if (/网络|连接 API|failed to fetch/i.test(error))
    return '无法连接服务，请检查网络后重试'
  return '账户同步失败，请稍后重试'
}
