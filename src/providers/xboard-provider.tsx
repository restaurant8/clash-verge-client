import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Stack,
  Typography,
} from '@mui/material'
import { invoke } from '@tauri-apps/api/core'
import {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { getVergeConfig, patchVergeConfig } from '@/services/cmds'
import { setDelayDisplayScale } from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import { queryClient } from '@/services/query-client'
import {
  XBOARD_AUTH_EXPIRED_EVENT,
  XboardApiClient,
  isXboardAuthExpiredError,
} from '@/services/xboard/api'
import { pushNameserverPolicy } from '@/services/xboard/dns-policy'
import {
  getCachedXboardConfig,
  resolveXboardRemoteConfig,
} from '@/services/xboard/remote-config'
import {
  clearXboardSession,
  readOfflineMode,
  readXboardSession,
  saveOfflineMode,
  saveXboardSession,
} from '@/services/xboard/session'
import {
  ensureXboardSubscriptionProfile,
  stopXboardCore,
  clearManagedXboardProfiles,
} from '@/services/xboard/subscription'
import type {
  XboardAccountSnapshot,
  XboardAuthPayload,
  XboardBootstrapData,
  XboardConnectionState,
  XboardRecord,
  XboardResourceCache,
  XboardRemoteConfig,
  XboardResolvedConfig,
  XboardSession,
} from '@/services/xboard/types'

import { XboardContext } from './xboard-context'

const asRecord = (value: unknown): XboardRecord =>
  value && typeof value === 'object' ? (value as XboardRecord) : {}

const asArray = (value: any): XboardRecord[] => {
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.data)) return value.data
  if (Array.isArray(value?.items)) return value.items
  return []
}

const extractAuthPayload = (payload: XboardAuthPayload) => {
  const data =
    payload?.data && typeof payload.data === 'object' ? payload.data : payload
  return data as XboardAuthPayload
}

const extractSubscribeToken = (value: XboardRecord, subscribePath?: string) => {
  for (const token of [value.token, value.subscribe_token]) {
    if (typeof token === 'string' && token.trim()) return token.trim()
  }
  if (typeof value.subscribe_url !== 'string') return ''
  try {
    // Only parse the response. Never navigate to or request this URL.
    const url = new URL(value.subscribe_url, 'https://example.invalid/')
    const token = url.searchParams.get('token')?.trim()
    if (token) return token
    const prefix = subscribePath?.replace(/^\/+|\/+$/g, '')
    if (prefix && url.pathname.startsWith(`/${prefix}/`)) {
      const segment = url.pathname.slice(prefix.length + 2).replace(/\/+$/, '')
      if (!segment.includes('/')) return decodeURIComponent(segment).trim()
    }
  } catch {
    return ''
  }
  return ''
}

const createEmptyResourceCache = (): XboardResourceCache => ({
  ticketDetails: {},
})

let nextSessionEpoch = 0
type SyncMode = 'startup' | 'login' | 'retry' | 'refresh' | 'connect'
const sessionChanged = () => new Error('登录状态或同步任务已变化，请重试')
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

type SubscriptionInitializationState = {
  status: 'idle' | 'loading' | 'error'
  message?: string
}

/** 关闭代理的 IPC 超时上限：超时按失败处理，避免卡死登出/断开流程。 */
const FORCE_DISABLE_PROXY_TIMEOUT_MS = 3000

// A timeout ends only the UI wait. Share the outstanding operation on retry,
// then refresh observed state even if the original caller has timed out.
// A late result must never finish a previous logout or clear another account.
let pendingDisable: Promise<boolean> | undefined
const forceDisableProxy = async (): Promise<boolean> => {
  const operation = (pendingDisable ??= patchVergeConfig({
    enable_system_proxy: false,
    enable_tun_mode: false,
  })
    .then(async () => {
      const state = await getVergeConfig()
      return !state.enable_system_proxy && !state.enable_tun_mode
    })
    .catch(() => false)
    .finally(() => {
      pendingDisable = undefined
      for (const key of [
        'getVergeConfig',
        'getSystemProxy',
        'getAutotemProxy',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] })
      }
    }))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), FORCE_DISABLE_PROXY_TIMEOUT_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const buildClient = (remote: XboardResolvedConfig, epoch: number) =>
  new XboardApiClient(
    remote.activeApiDomain,
    remote.remoteConfig.custom_ua || 'muacloud/1.0',
    remote.apiDomains,
    remote.apiRequestDomains,
    epoch,
  )

const fallbackUnlessAuthExpired = <T,>(error: unknown, fallback: T) => {
  if (isXboardAuthExpiredError(error)) throw error
  return fallback
}

const loadAccountSnapshot = async (
  client: XboardApiClient,
  session: XboardSession,
  check: () => void,
  verifySession: boolean,
  subscribePath: string,
): Promise<XboardAccountSnapshot> => {
  if (verifySession) {
    await client.checkLogin(session.authData)
    check()
  }

  const [userInfo, subscribeInfo, serverPayload, noticePayload] =
    await Promise.all([
      client.userInfo(session.authData),
      client.getSubscribe(session.authData),
      client.fetchServers(session.authData).catch((error) => {
        if (isXboardAuthExpiredError(error)) throw error
        throw new Error('获取线路失败，请检查网络后重试')
      }),
      client
        .notices(session.authData)
        .catch((error) => fallbackUnlessAuthExpired(error, [])),
    ])
  check()
  if (
    !userInfo ||
    typeof userInfo !== 'object' ||
    !subscribeInfo ||
    typeof subscribeInfo !== 'object'
  ) {
    throw new Error('账户信息不完整，请稍后刷新')
  }
  // An empty list is a legitimate entitlement result. A failed/malformed
  // response must not clear the active profile or suggest buying a plan.
  if (
    ![serverPayload, serverPayload?.data, serverPayload?.items].some(
      Array.isArray,
    )
  ) {
    throw new Error('线路信息不完整，请稍后刷新')
  }

  // The saved session may predate a subscription reset. Only the fresh
  // getSubscribe response can authorize reusing a local profile.
  const subscribeToken = extractSubscribeToken(subscribeInfo, subscribePath)
  const appConfig = subscribeToken
    ? await client.appConfig(subscribeToken).catch(() => undefined)
    : undefined
  return {
    session: {
      ...session,
      subscribeToken,
      email: userInfo?.email ?? userInfo?.user?.email ?? session.email,
    },
    userInfo,
    subscribeInfo,
    servers: asArray(serverPayload),
    appConfig,
    notices: asArray(noticePayload),
  }
}

const loadPublicBootstrap = async (
  client: XboardApiClient,
): Promise<XboardBootstrapData> => {
  try {
    return asRecord(await client.appBootstrap()) as XboardBootstrapData
  } catch {
    const guestConfig = asRecord(await client.guestConfig())
    return {
      app_info: guestConfig,
      public_ui_config: guestConfig,
      guest_config: guestConfig,
      features: {
        enable_register:
          guestConfig.enable_register ??
          guestConfig.register_enable ??
          guestConfig.is_register,
        stop_register:
          guestConfig.stop_register ?? guestConfig.disable_registration,
        email_gmail_limit_enable:
          guestConfig.email_gmail_limit_enable ??
          guestConfig.gmail_alias_limit ??
          guestConfig.disable_gmail_alias,
        email_verify: guestConfig.email_verify ?? guestConfig.is_email_verify,
        invite_force: guestConfig.invite_force ?? guestConfig.is_invite_force,
        captcha: guestConfig.captcha ?? guestConfig.is_captcha,
        is_captcha:
          guestConfig.is_captcha ??
          guestConfig.captcha_enable ??
          guestConfig.enable_captcha,
        captcha_enable:
          guestConfig.captcha_enable ??
          guestConfig.is_captcha ??
          guestConfig.enable_captcha,
        captcha_type: guestConfig.captcha_type,
        recaptcha_site_key: guestConfig.recaptcha_site_key,
        recaptcha_v3_site_key: guestConfig.recaptcha_v3_site_key,
        turnstile_site_key: guestConfig.turnstile_site_key,
      },
    }
  }
}

export const XboardProvider = ({ children }: { children: ReactNode }) => {
  const [remote, setRemote] = useState<XboardResolvedConfig>(() =>
    getCachedXboardConfig(),
  )
  const [session, setSession] = useState<XboardSession | null>(null)
  const [sessionEpoch, setSessionEpoch] = useState(() => ++nextSessionEpoch)
  const epochRef = useRef(sessionEpoch)
  const sessionRef = useRef<XboardSession | null>(null)
  const startupSessionRef = useRef<Promise<XboardSession | null> | null>(null)
  const mountedRef = useRef(true)
  const syncIdRef = useRef(0)
  const remoteRequestRef = useRef(0)
  const resourceRequestsRef = useRef(new Map<string, symbol>())
  const [offlineMode, setOfflineMode] = useState(() => readOfflineMode())
  const [userInfo, setUserInfo] = useState<XboardRecord | undefined>()
  const [subscribeInfo, setSubscribeInfo] = useState<XboardRecord | undefined>()
  const [servers, setServers] = useState<XboardRecord[]>([])
  const [appConfig, setAppConfig] = useState<XboardRecord | undefined>()
  const [notices, setNotices] = useState<XboardRecord[]>([])
  const [resourceCache, setResourceCache] = useState<XboardResourceCache>(() =>
    createEmptyResourceCache(),
  )
  const [booting, setBooting] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  // 首次账号快照是否已落地；未落地前 UI 不应把空数据当成"待开通/已过期"
  const [accountHydrated, setAccountHydrated] = useState(false)
  const [lastError, setLastError] = useState<string | undefined>()
  const [connection, setConnection] = useState<XboardConnectionState>({
    status: 'disconnected',
  })
  const logoutInProgressRef = useRef(false)
  const [subscriptionInitialization, setSubscriptionInitialization] =
    useState<SubscriptionInitializationState>({ status: 'idle' })

  const client = useMemo(
    () => buildClient(remote, sessionEpoch),
    [remote, sessionEpoch],
  )

  useEffect(() => {
    setDelayDisplayScale(remote.remoteConfig.delay_display_scale)
  }, [remote.remoteConfig.delay_display_scale])

  // 远程下发的 DNS 策略:落盘后由内核配置生成流程在所有覆写之后合并。
  useEffect(() => {
    void pushNameserverPolicy(remote.remoteConfig.dns_nameserver_policy)
  }, [remote.remoteConfig.dns_nameserver_policy])

  // Empty means the server does not control this preference.  When present,
  // apply it through the same full regeneration path as the settings switch.
  useEffect(() => {
    const value = remote.remoteConfig.dns_overwrite_enabled
    if (value === '') return
    const enabled = value === true
    void patchVergeConfig({ enable_dns_settings: enabled })
      .then(() => invoke('apply_dns_config', { apply: enabled }))
      .catch((error) =>
        console.warn(
          '[Xboard] failed to apply remote DNS overwrite switch',
          error,
        ),
      )
  }, [remote.remoteConfig.dns_overwrite_enabled])

  const refreshRemoteConfig = useCallback(async (force = false) => {
    const id = ++remoteRequestRef.current
    const next = await resolveXboardRemoteConfig({ force })
    if (!mountedRef.current || remoteRequestRef.current !== id) return next
    setRemote((current) => ({
      ...next,
      bootstrap: next.bootstrap ?? current.bootstrap,
    }))
    return next
  }, [])

  const advanceEpoch = useCallback(() => {
    const epoch = ++nextSessionEpoch
    epochRef.current = epoch
    resourceRequestsRef.current.clear()
    // Do not remount account-bound screens with the outgoing identity.
    if (!logoutInProgressRef.current) setSessionEpoch(epoch)
    return epoch
  }, [])

  const isCurrent = useCallback(
    (epoch: number) =>
      mountedRef.current &&
      epoch === epochRef.current &&
      !logoutInProgressRef.current,
    [],
  )

  const replaceSession = useCallback((next: XboardSession | null) => {
    sessionRef.current = next
    setSession(next)
    setUserInfo(undefined)
    setSubscribeInfo(undefined)
    setServers([])
    setAppConfig(undefined)
    setNotices([])
    setAccountHydrated(false)
    setConnection({ status: 'disconnected' })
    setResourceCache(createEmptyResourceCache())
    setRefreshing(false)
    setSubscriptionInitialization({ status: 'idle' })
  }, [])

  const signOut = useCallback(
    async (expectedEpoch: number, force = false) => {
      if (!isCurrent(expectedEpoch)) return
      logoutInProgressRef.current = true
      const epoch = advanceEpoch()
      const check = () => {
        if (!mountedRef.current || epochRef.current !== epoch)
          throw sessionChanged()
      }
      try {
        const disabled = await forceDisableProxy()
        if (!mountedRef.current || epochRef.current !== epoch) return
        if (!disabled && !force) {
          const message =
            '暂时无法确认代理已关闭，已取消退出登录。请检查代理开关后重试'
          setLastError(message)
          showNotice.error(message)
          return
        }
        if (!disabled) {
          showNotice.error(
            '关闭系统代理失败，请在系统设置中手动关闭代理，否则可能无法上网',
          )
        }
        clearXboardSession()
        try {
          await clearManagedXboardProfiles(check)
        } catch {
          if (!mountedRef.current || epochRef.current !== epoch) return
          showNotice.error('本地账户线路清理失败，请重启客户端重试')
        }
        if (mountedRef.current && epochRef.current === epoch)
          replaceSession(null)
      } finally {
        logoutInProgressRef.current = false
        if (mountedRef.current && epochRef.current === epoch) {
          setSessionEpoch(epoch)
          // Invalidated refresh/connect tasks will skip their own finally.
          setRefreshing(false)
          setBooting(false)
          setSubscriptionInitialization({ status: 'idle' })
          setConnection((prev) =>
            prev.status === 'connecting' ? { status: 'disconnected' } : prev,
          )
        }
      }
    },
    [advanceEpoch, isCurrent, replaceSession],
  )

  const logout = useCallback(
    (options: { force?: boolean } = {}) => signOut(sessionEpoch, options.force),
    [sessionEpoch, signOut],
  )

  const enterOfflineMode = useCallback(() => {
    setOfflineMode(true)
    saveOfflineMode(true)
  }, [])

  const exitOfflineMode = useCallback(() => {
    setOfflineMode(false)
    saveOfflineMode(false)
  }, [])

  useEffect(() => {
    const handleEvent = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const epoch = event.detail?.sessionEpoch
      if (!sessionRef.current || !isCurrent(epoch)) return
      const message = event.detail?.message || '登录状态已失效，请重新登录'
      setLastError(message)
      showNotice.error(message)
      void signOut(epoch, true)
    }
    window.addEventListener(XBOARD_AUTH_EXPIRED_EVENT, handleEvent)
    return () =>
      window.removeEventListener(XBOARD_AUTH_EXPIRED_EVENT, handleEvent)
  }, [isCurrent, signOut])

  // A manual refresh or a new connection can also supersede an earlier
  // startup snapshot within the same authenticated session.
  const synchronize = useCallback(
    async (
      mode: SyncMode,
      epoch: number,
      api: XboardApiClient,
      config: XboardRemoteConfig,
    ) => {
      const current = sessionRef.current
      if (!current || !isCurrent(epoch)) return false
      const id = ++syncIdRef.current
      const valid = () => isCurrent(epoch) && syncIdRef.current === id
      const check = () => {
        if (!valid()) throw sessionChanged()
      }
      const initialize = mode === 'login' || mode === 'retry'
      setLastError(undefined)
      setRefreshing(mode === 'refresh' || mode === 'connect')
      setSubscriptionInitialization({ status: initialize ? 'loading' : 'idle' })
      if (mode === 'connect') {
        setConnection({ status: 'connecting', message: '正在检查线路' })
      } else {
        setConnection((prev) =>
          prev.status === 'connecting' ? { status: 'disconnected' } : prev,
        )
      }
      let accountLoaded = false
      try {
        const snapshot = await loadAccountSnapshot(
          api,
          current,
          check,
          mode !== 'login',
          config.subscribe_path,
        )
        check()
        sessionRef.current = snapshot.session
        setSession(snapshot.session)
        if (
          current.subscribeToken !== snapshot.session.subscribeToken ||
          current.email !== snapshot.session.email
        ) {
          saveXboardSession(snapshot.session)
        }
        setUserInfo(snapshot.userInfo)
        setSubscribeInfo(snapshot.subscribeInfo)
        const missingToken =
          snapshot.servers.length > 0 && !snapshot.session.subscribeToken
        setServers(missingToken ? [] : snapshot.servers)
        setAppConfig(snapshot.appConfig)
        setNotices(snapshot.notices)
        accountLoaded = !missingToken
        setAccountHydrated(accountLoaded)

        if (snapshot.servers.length && !missingToken) {
          await ensureXboardSubscriptionProfile(
            api,
            snapshot.session.subscribeToken,
            config,
            snapshot.subscribeInfo,
            {
              check,
              allowCached: mode === 'startup',
              restart: mode === 'connect',
            },
          )
          check()
        } else {
          await clearManagedXboardProfiles(check, forceDisableProxy)
          check()
          setConnection({ status: 'disconnected' })
          if (missingToken) throw new Error('未能获取订阅信息，请刷新账户')
          if (mode === 'connect') {
            throw new Error('暂时没有可用线路，请刷新账户或检查套餐')
          }
        }
        if (mode === 'connect') {
          setConnection({
            status: 'connected',
            message: '已通过权益校验并加载订阅',
            connectedAt: Date.now(),
          })
        }
        setSubscriptionInitialization({ status: 'idle' })
        return true
      } catch (error) {
        if (!valid()) return false
        if (isXboardAuthExpiredError(error)) {
          void signOut(epoch, true)
          return false
        }
        const message = errorText(error)
        if (!accountLoaded) setAccountHydrated(false)
        setLastError(message)
        if (initialize) {
          setSubscriptionInitialization({ status: 'error', message })
        } else if (mode === 'connect') {
          setConnection({ status: 'error', message })
          showNotice.error(message)
          throw error
        } else {
          showNotice.error(`账号同步失败：${message}`)
        }
        return false
      } finally {
        if (valid()) setRefreshing(false)
      }
    },
    [isCurrent, signOut],
  )

  const sync = useCallback(
    (mode: SyncMode) =>
      synchronize(mode, sessionEpoch, client, remote.remoteConfig),
    [client, remote.remoteConfig, sessionEpoch, synchronize],
  )
  const refreshAccount = useCallback(() => sync('refresh'), [sync])
  const retrySubscriptionInitialization = useCallback(
    () => sync('retry'),
    [sync],
  )

  // Request keys isolate ticket details as well as resource types. Only
  // the latest request in the same session may publish a result or error.
  const loadResource = useCallback(
    async (
      key: string,
      load: (
        auth: string,
      ) => Promise<(cache: XboardResourceCache) => XboardResourceCache>,
    ) => {
      const current = sessionRef.current
      if (!current || !isCurrent(sessionEpoch)) return
      const id = Symbol()
      resourceRequestsRef.current.set(key, id)
      const valid = () =>
        isCurrent(sessionEpoch) && resourceRequestsRef.current.get(key) === id
      try {
        const update = await load(current.authData)
        if (valid()) setResourceCache(update)
      } catch (error) {
        if (valid()) throw error
      } finally {
        if (valid()) resourceRequestsRef.current.delete(key)
      }
    },
    [isCurrent, sessionEpoch],
  )

  const loadPlans = useCallback(
    async (force = false) => {
      if (!force && resourceCache.plans && resourceCache.payments) return
      await loadResource('plans', async (auth) => {
        const [plans, payments] = await Promise.all([
          client.plans(auth),
          client
            .paymentMethods(auth)
            .catch((error) => fallbackUnlessAuthExpired(error, [])),
        ])
        return (prev) => ({
          ...prev,
          plans: asArray(plans),
          payments: asArray(payments),
        })
      })
    },
    [client, loadResource, resourceCache.plans, resourceCache.payments],
  )

  const loadOrders = useCallback(
    async (force = false) => {
      if (!force && resourceCache.orders) return
      await loadResource('orders', async (auth) => {
        const orders = asArray(await client.orders(auth))
        return (prev) => ({ ...prev, orders })
      })
    },
    [client, loadResource, resourceCache.orders],
  )

  const loadTickets = useCallback(
    async (force = false) => {
      if (!force && resourceCache.tickets) return
      await loadResource('tickets', async (auth) => {
        const tickets = asArray(await client.tickets(auth))
        return (prev) => ({ ...prev, tickets })
      })
    },
    [client, loadResource, resourceCache.tickets],
  )

  const loadTicketDetail = useCallback(
    async (id: string, force = false) => {
      if (!id || (!force && resourceCache.ticketDetails[id])) return
      await loadResource(`ticket:${id}`, async (auth) => {
        const detail = await client.tickets(auth, id)
        return (prev) => ({
          ...prev,
          ticketDetails: { ...prev.ticketDetails, [id]: detail },
        })
      })
    },
    [client, loadResource, resourceCache.ticketDetails],
  )

  const loadActiveSessions = useCallback(
    async (force = false) => {
      if (!force && resourceCache.activeSessions) return
      await loadResource('activeSessions', async (auth) => {
        const activeSessions = asArray(await client.activeSessions(auth))
        return (prev) => ({ ...prev, activeSessions })
      })
    },
    [client, loadResource, resourceCache.activeSessions],
  )

  const loadTrafficLogs = useCallback(
    async (force = false) => {
      if (!force && resourceCache.trafficLogs) return
      await loadResource('trafficLogs', async (auth) => {
        const trafficLogs = asArray(await client.trafficLogs(auth))
        return (prev) => ({ ...prev, trafficLogs })
      })
    },
    [client, loadResource, resourceCache.trafficLogs],
  )

  const authenticate = useCallback(
    async (
      label: '登录' | '注册',
      email: string,
      request: () => Promise<XboardAuthPayload>,
    ) => {
      if (sessionRef.current || !isCurrent(sessionEpoch)) throw sessionChanged()
      const epoch = advanceEpoch()
      const check = () => {
        if (!isCurrent(epoch)) throw sessionChanged()
      }
      setRefreshing(true)
      setLastError(undefined)
      try {
        const payload = extractAuthPayload(await request())
        check()
        if (!payload.auth_data) throw new Error(`${label}响应缺少 auth_data`)
        // A previous interrupted logout may have left a managed profile behind.
        await clearManagedXboardProfiles(check, forceDisableProxy)
        check()
        const nextSession: XboardSession = {
          authData: payload.auth_data,
          subscribeToken: extractSubscribeToken(payload),
          isAdmin: Boolean(payload.is_admin),
          email,
          loggedInAt: Date.now(),
        }
        replaceSession(nextSession)
        saveXboardSession(nextSession)
        exitOfflineMode()
        showNotice.success(`${label}成功，正在后台同步账号与订阅`)
        void synchronize(
          'login',
          epoch,
          buildClient(remote, epoch),
          remote.remoteConfig,
        )
      } catch (error) {
        if (isCurrent(epoch)) {
          const message = errorText(error)
          setLastError(message)
          showNotice.error(message)
          setRefreshing(false)
        }
        throw error
      }
    },
    [
      advanceEpoch,
      exitOfflineMode,
      isCurrent,
      remote,
      replaceSession,
      sessionEpoch,
      synchronize,
    ],
  )

  const login = useCallback(
    (email: string, password: string) =>
      authenticate('登录', email, () => client.login(email, password)),
    [authenticate, client],
  )
  const register = useCallback(
    (payload: Record<string, unknown>) =>
      authenticate('注册', String(payload.email ?? ''), () =>
        client.register(payload),
      ),
    [authenticate, client],
  )

  const connect = useCallback(async () => {
    if (!(await sync('connect'))) throw sessionChanged()
  }, [sync])

  const disconnect = useCallback(async () => {
    if (!isCurrent(sessionEpoch)) throw sessionChanged()
    const requestId = ++syncIdRef.current
    const check = () => {
      if (!isCurrent(sessionEpoch) || syncIdRef.current !== requestId)
        throw sessionChanged()
    }
    setRefreshing(false)
    setSubscriptionInitialization({ status: 'idle' })
    const proxyDisabled = await forceDisableProxy()
    check()
    if (!proxyDisabled) {
      const message = '关闭系统代理失败，已取消断开连接，以免设备断网'
      showNotice.error(message)
      throw new Error(message)
    }
    await stopXboardCore(check)
    check()
    setConnection({ status: 'disconnected' })
    showNotice.info('已断开连接')
  }, [isCurrent, sessionEpoch])

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    const epoch = epochRef.current
    const syncAtStart = syncIdRef.current
    const valid = () =>
      !cancelled && isCurrent(epoch) && syncIdRef.current === syncAtStart
    const check = () => {
      if (!valid()) throw sessionChanged()
    }
    const initialize = async () => {
      try {
        // Credential storage is local. Do not wait for configuration or
        // remote login verification before showing the cached account.
        startupSessionRef.current ??= readXboardSession()
        const stored = await startupSessionRef.current
        check()
        startupSessionRef.current = null
        replaceSession(stored)
        setBooting(false)
        if (!stored) {
          void clearManagedXboardProfiles(check, forceDisableProxy).catch(
            () => {
              if (valid())
                showNotice.error('本地账户线路清理失败，请重启客户端重试')
            },
          )
        }
        const nextRemote = await refreshRemoteConfig(true)
        if (cancelled) return
        const api = buildClient(nextRemote, epoch)
        void loadPublicBootstrap(api)
          .then((bootstrap) => {
            if (!cancelled) {
              setRemote((prev) =>
                prev.fetchedAt === nextRemote.fetchedAt
                  ? { ...prev, bootstrap }
                  : prev,
              )
            }
          })
          .catch(() => undefined)
        if (stored && valid()) {
          await synchronize('startup', epoch, api, nextRemote.remoteConfig)
        }
      } catch (error) {
        if (valid()) setLastError(errorText(error))
      } finally {
        if (!cancelled) setBooting(false)
      }
    }
    void initialize()
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [isCurrent, refreshRemoteConfig, replaceSession, synchronize])

  const value = useMemo(
    () => ({
      remote,
      client,
      session,
      sessionEpoch,
      userInfo,
      subscribeInfo,
      servers,
      appConfig,
      notices,
      resourceCache,
      booting,
      refreshing,
      accountHydrated,
      connection,
      lastError,
      offlineMode,
      enterOfflineMode,
      exitOfflineMode,
      refreshRemoteConfig,
      refreshAccount,
      loadPlans,
      loadOrders,
      loadTickets,
      loadTicketDetail,
      loadActiveSessions,
      loadTrafficLogs,
      login,
      register,
      logout,
      connect,
      disconnect,
    }),
    [
      accountHydrated,
      appConfig,
      booting,
      client,
      connect,
      connection,
      disconnect,
      enterOfflineMode,
      exitOfflineMode,
      lastError,
      loadActiveSessions,
      loadOrders,
      loadPlans,
      loadTicketDetail,
      loadTickets,
      loadTrafficLogs,
      login,
      logout,
      notices,
      offlineMode,
      refreshAccount,
      refreshRemoteConfig,
      refreshing,
      register,
      remote,
      resourceCache,
      servers,
      session,
      sessionEpoch,
      subscribeInfo,
      userInfo,
    ],
  )

  return (
    <XboardContext value={value}>
      {children}
      {subscriptionInitialization.status !== 'idle' && (
        <Box
          sx={{
            position: 'fixed',
            inset: 0,
            zIndex: (theme) => theme.zIndex.modal + 10,
            display: 'grid',
            placeItems: 'center',
            bgcolor: 'background.default',
            p: 3,
          }}
          data-tauri-drag-region="true"
        >
          <Stack
            spacing={2}
            sx={{ width: '100%', maxWidth: 420, alignItems: 'center' }}
          >
            {subscriptionInitialization.status === 'loading' ? (
              <>
                <CircularProgress size={34} />
                <Typography variant="h6" sx={{ fontWeight: 800 }}>
                  正在为你准备线路
                </Typography>
              </>
            ) : (
              <>
                <Typography variant="h6" sx={{ fontWeight: 800 }}>
                  暂时无法加载线路
                </Typography>
                <Alert severity="error" sx={{ width: '100%' }}>
                  {subscriptionInitialization.message ||
                    '请检查网络连接后重试。'}
                </Alert>
                <Stack direction="row" spacing={1.5}>
                  <Button
                    variant="contained"
                    onClick={() => void retrySubscriptionInitialization()}
                  >
                    重新初始化
                  </Button>
                  <Button variant="outlined" onClick={() => void logout()}>
                    退出登录
                  </Button>
                </Stack>
              </>
            )}
          </Stack>
        </Box>
      )}
    </XboardContext>
  )
}
