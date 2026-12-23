import { invoke } from '@tauri-apps/api/core'
import {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { usePayment } from '@/hooks/use-payment'
import { DelayDisplayContext } from '@/providers/delay-display-context'
import { patchVergeConfig } from '@/services/cmds'
import { createDelayDisplay } from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import { queryClient } from '@/services/query-client'
import { serverList } from '@/services/xboard/account-state'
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
  readSubscriptionSyncAt,
  readXboardSession,
  saveOfflineMode,
  saveXboardSession,
  writeSubscriptionSyncAt,
} from '@/services/xboard/session'
import {
  ensureXboardSubscriptionProfile,
  getActiveSubscriptionToken,
  managedProfileMessage,
} from '@/services/xboard/subscription'
import type {
  XboardAccountSnapshot,
  XboardAuthPayload,
  XboardBootstrapData,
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

const extractSubscribeToken = (...values: any[]) => {
  for (const value of values) {
    if (!value) continue
    if (typeof value === 'string' && value) return value
    if (typeof value.token === 'string' && value.token) return value.token
    if (typeof value.subscribe_token === 'string' && value.subscribe_token) {
      return value.subscribe_token
    }
    if (typeof value.subscribe_url === 'string') {
      const match = value.subscribe_url.match(/token=([^&]+)/)
      if (match?.[1]) return decodeURIComponent(match[1])
    }
  }
  return ''
}

const createEmptyResourceCache = (): XboardResourceCache => ({
  ticketDetails: {},
})

/**
 * Cooldown between automatic startup subscription re-pulls. Within this window
 * the app boots straight from the cached profile instead of re-fetching the
 * subscription on every launch. Manual "更新节点" always bypasses this.
 */
const SUBSCRIPTION_SYNC_COOLDOWN_MS = 2 * 60 * 60 * 1000

/** 关闭代理的 IPC 超时上限：超时按失败处理，避免卡死登出/断开流程。 */
const FORCE_DISABLE_PROXY_TIMEOUT_MS = 3000

/**
 * 兜底：强制关闭系统代理与 TUN 并持久化。
 * 退出登录 / 断开连接前必须先执行完成，否则系统代理仍指向本地端口，
 * 内核一旦停止或配置失效，设备会断网，连登录接口都无法访问。
 *
 * @returns 是否确认关闭成功；失败/超时返回 false，由调用方决定提示或中止。
 */
const forceDisableProxy = async (): Promise<boolean> => {
  try {
    await Promise.race([
      patchVergeConfig({
        enable_system_proxy: false,
        enable_tun_mode: false,
      }),
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error('关闭系统代理超时')),
          FORCE_DISABLE_PROXY_TIMEOUT_MS,
        )
      }),
    ])
    return true
  } catch (error) {
    console.warn('[Xboard] failed to force-disable system proxy', error)
    return false
  }
}

const buildClient = (remote: XboardResolvedConfig) =>
  new XboardApiClient(
    remote.activeApiDomain,
    remote.remoteConfig.custom_ua || 'muacloud/1.0',
    remote.apiDomains,
    remote.apiRequestDomains,
  )

const fallbackUnlessAuthExpired = <T,>(error: unknown, fallback: T) => {
  if (isXboardAuthExpiredError(error)) throw error
  return fallback
}

const loadAccountSnapshot = async (
  client: XboardApiClient,
  session: XboardSession,
  verifySession: boolean,
  onDetails: (user: XboardRecord, subscription: XboardRecord) => void,
): Promise<XboardAccountSnapshot> => {
  if (verifySession) {
    await client.checkLogin(session.authData)
  }

  // Customer support can identify a verified account even when the
  // server list is delayed or unavailable. Entitlements still wait for it.
  const details = Promise.all([
    client.userInfo(session.authData),
    client.getSubscribe(session.authData),
  ]).then(([user, subscription]) => {
    if (
      !subscription ||
      typeof subscription !== 'object' ||
      Array.isArray(subscription)
    ) {
      throw new Error('套餐信息暂时不可用')
    }
    onDetails(user, subscription)
    return { userInfo: user, subscribeInfo: subscription }
  })
  const [{ userInfo, subscribeInfo }, serverPayload, appConfig, noticePayload] =
    await Promise.all([
      details,
      client
        .fetchServers(session.authData)
        .catch((error) => fallbackUnlessAuthExpired(error, undefined)),
      session.subscribeToken
        ? client.appConfig(session.subscribeToken).catch(() => undefined)
        : undefined,
      client
        .notices(session.authData)
        .catch((error) => fallbackUnlessAuthExpired(error, [])),
    ])
  const subscribeToken = extractSubscribeToken(
    subscribeInfo,
    session.subscribeToken,
  )

  const nextSession = {
    ...session,
    subscribeToken,
    email: userInfo?.email ?? userInfo?.user?.email ?? session.email,
  }

  return {
    session: nextSession,
    userInfo,
    subscribeInfo,
    servers: serverList(serverPayload),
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
  const [session, setSession] = useState<XboardSession | null>(() =>
    readXboardSession(),
  )
  const [offlineMode, setOfflineMode] = useState(() => readOfflineMode())
  const [userInfo, setUserInfo] = useState<XboardRecord | undefined>()
  const [subscribeInfo, setSubscribeInfo] = useState<XboardRecord | undefined>()
  const [servers, setServers] = useState<XboardRecord[]>([])
  const [appConfig, setAppConfig] = useState<XboardRecord | undefined>()
  const [notices, setNotices] = useState<XboardRecord[]>([])
  const [resourceCache, setResourceCache] = useState<XboardResourceCache>(() =>
    createEmptyResourceCache(),
  )
  const [refreshing, setRefreshing] = useState(Boolean(session))
  // 首次账号快照是否已落地；未落地前 UI 不应把空数据当成"待开通/已过期"
  const [accountHydrated, setAccountHydrated] = useState(false)
  const [lastError, setLastError] = useState<string | undefined>()
  const [profileReady, setProfileReady] = useState(false)
  const syncRef = useRef<Promise<boolean> | null>(null)
  const lastAuthExpiredNoticeAtRef = useRef(0)
  const authOperationRef = useRef(0)
  const logoutInProgressRef = useRef(false)
  const client = useMemo(() => buildClient(remote), [remote])

  const delayDisplay = useMemo(
    () => createDelayDisplay(remote.remoteConfig.delay_display_scale),
    [remote.remoteConfig.delay_display_scale],
  )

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
    const next = await resolveXboardRemoteConfig({ force })
    setRemote((current) => ({
      ...next,
      bootstrap: next.bootstrap ?? current.bootstrap,
    }))
    return next
  }, [])

  const clearResourceCache = useCallback(() => {
    setResourceCache(createEmptyResourceCache())
  }, [])

  const applySnapshot = useCallback((snapshot: XboardAccountSnapshot) => {
    setSession(snapshot.session)
    saveXboardSession(snapshot.session)
    setUserInfo(snapshot.userInfo)
    setSubscribeInfo(snapshot.subscribeInfo)
    setServers(snapshot.servers)
    setAppConfig(snapshot.appConfig)
    setNotices(snapshot.notices)
    setAccountHydrated(true)
  }, [])

  const cancelPaymentRef = useRef<() => void>(() => {})
  const logout = useCallback(
    async (options: { force?: boolean } = {}) => {
      // 防重入：await 关代理期间重复触发（连点按钮 / 登录态失效事件叠加）只执行一次
      if (logoutInProgressRef.current) return
      logoutInProgressRef.current = true

      // 立即作废所有进行中的账号/订阅操作，避免 await 期间旧请求回写状态
      authOperationRef.current += 1
      cancelPaymentRef.current()
      syncRef.current = null
      setRefreshing(false)

      try {
        // 兜底：必须先确认系统代理/TUN 已关闭再清除登录态，
        // 否则登录页的请求会走失效代理导致断网、无法重新登录
        const proxyDisabled = await forceDisableProxy()
        if (!proxyDisabled) {
          if (!options.force) {
            // 手动退出：严格保证“先关代理再登出”，关闭失败则取消本次登出
            showNotice.error(
              '关闭系统代理失败，已取消退出登录；请重试或先手动关闭系统代理',
            )
            return
          }
          // 强制登出（登录态已在服务端失效）无法取消，只能强提示用户手动处理
          showNotice.error(
            '关闭系统代理失败，请在系统设置中手动关闭代理，否则可能无法上网',
          )
        }
      } finally {
        logoutInProgressRef.current = false
      }

      clearXboardSession()
      setSession(null)
      setUserInfo(undefined)
      setSubscribeInfo(undefined)
      setServers([])
      setAppConfig(undefined)
      setNotices([])
      setAccountHydrated(false)
      setRefreshing(false)
      setProfileReady(false)
      setLastError(undefined)
      syncRef.current = null
      clearResourceCache()
    },
    [clearResourceCache],
  )

  const enterOfflineMode = useCallback(() => {
    setOfflineMode(true)
    saveOfflineMode(true)
  }, [])

  const exitOfflineMode = useCallback(() => {
    setOfflineMode(false)
    saveOfflineMode(false)
  }, [])

  const notifyAuthExpired = useCallback((message: string) => {
    const now = Date.now()
    if (now - lastAuthExpiredNoticeAtRef.current < 1000) return
    lastAuthExpiredNoticeAtRef.current = now
    const prompt = '登录状态已失效，请重新登录'
    showNotice.error(message === prompt ? prompt : `${prompt}：${message}`)
  }, [])

  const handleAuthExpired = useCallback(
    (error: unknown) => {
      if (!isXboardAuthExpiredError(error)) return false
      const message = error.message || '登录状态已失效，请重新登录'
      setLastError(message)
      void logout({ force: true })
      notifyAuthExpired(message)
      return true
    },
    [logout, notifyAuthExpired],
  )

  useEffect(() => {
    const handleEvent = (event: Event) => {
      const detail =
        event instanceof CustomEvent && typeof event.detail === 'object'
          ? event.detail
          : undefined
      const message =
        typeof detail?.message === 'string' && detail.message
          ? detail.message
          : '登录状态已失效，请重新登录'

      setLastError(message)
      void logout({ force: true })
      notifyAuthExpired(message)
    }

    window.addEventListener(XBOARD_AUTH_EXPIRED_EVENT, handleEvent)
    return () => {
      window.removeEventListener(XBOARD_AUTH_EXPIRED_EVENT, handleEvent)
    }
  }, [logout, notifyAuthExpired])

  // Startup, sign-in and manual updates share one writer. Never let a late
  // result from the previous session replace the active subscription.
  const syncAccount = useCallback(
    (
      api: XboardApiClient,
      account: XboardSession,
      config: XboardRemoteConfig,
      reason: 'startup' | 'signin' | 'manual',
    ): Promise<boolean> => {
      if (logoutInProgressRef.current) return Promise.resolve(false)
      if (syncRef.current) return syncRef.current
      const operation = authOperationRef.current
      const current = () => operation === authOperationRef.current
      setRefreshing(true)
      setLastError(undefined)
      const task: Promise<boolean> = (async () => {
        let stage = '账户或节点信息加载失败，请检查网络后重试'
        try {
          const active = await getActiveSubscriptionToken().catch(() => '')
          if (!current()) return false
          setProfileReady(Boolean(active && active === account.subscribeToken))
          const snapshot = await loadAccountSnapshot(
            api,
            account,
            reason !== 'signin',
            (user, subscription) => {
              if (current() && syncRef.current === task) {
                setUserInfo(user)
                setSubscribeInfo(subscription)
              }
            },
          )
          if (!current()) return false
          applySnapshot(snapshot)
          const token = snapshot.session.subscribeToken
          const cached = Boolean(active && active === token)
          setProfileReady(cached && snapshot.servers.length > 0)
          if (!snapshot.servers.length) return false
          if (!token) {
            stage = '未能获取订阅信息，请稍后重试'
            throw new Error(stage)
          }
          const age = Date.now() - (readSubscriptionSyncAt() ?? 0)
          if (
            reason === 'startup' &&
            cached &&
            age >= 0 &&
            age < SUBSCRIPTION_SYNC_COOLDOWN_MS
          )
            return true
          stage = '节点更新未完成，请稍后重试'
          await ensureXboardSubscriptionProfile(
            api,
            token,
            config,
            snapshot.subscribeInfo,
            current,
          )
          if (!current()) return false
          writeSubscriptionSyncAt(Date.now())
          // For a switch wait for a fresh core snapshot, not a pending reply
          // from the previous account. Keep existing rows visible on a refresh.
          const key = { queryKey: ['getProxies'] }
          if (cached) {
            await queryClient.invalidateQueries(key, { cancelRefetch: false })
          } else {
            await queryClient.resetQueries(key)
          }
          if (!current()) return false
          setProfileReady(true)
          if (queryClient.getQueryState(key.queryKey)?.status === 'error') {
            stage = '本地服务未响应，请重试或运行网络诊断'
            throw new Error(stage)
          }
          return true
        } catch (error) {
          if (current() && !handleAuthExpired(error))
            setLastError(managedProfileMessage(error) ?? stage)
          return false
        } finally {
          if (current()) {
            syncRef.current = null
            setRefreshing(false)
          }
        }
      })()
      syncRef.current = task
      return task
    },
    [applySnapshot, handleAuthExpired],
  )

  const refreshAccount = useCallback(
    () =>
      session
        ? syncAccount(client, session, remote.remoteConfig, 'manual')
        : Promise.resolve(false),
    [client, session, remote.remoteConfig, syncAccount],
  )

  const loadPlans = useCallback(
    async (force = false) => {
      if (!session) return
      if (!force && resourceCache.plans && resourceCache.payments) return

      const [planPayload, paymentPayload] = await Promise.all([
        client.plans(session.authData),
        client
          .paymentMethods(session.authData)
          .catch((error) => fallbackUnlessAuthExpired(error, [])),
      ])

      setResourceCache((prev) => ({
        ...prev,
        plans: asArray(planPayload),
        payments: asArray(paymentPayload),
      }))
    },
    [client, resourceCache.payments, resourceCache.plans, session],
  )

  const orderRequestRef = useRef(0)
  const loadOrders = useCallback(
    async (force = false) => {
      if (!session) return
      if (!force && resourceCache.orders) return resourceCache.orders

      const operation = authOperationRef.current
      const request = ++orderRequestRef.current
      const payload = await client.orders(session.authData)
      if (
        operation !== authOperationRef.current ||
        request !== orderRequestRef.current
      )
        return
      const orders = [
        payload,
        payload?.data,
        payload?.items,
        payload?.list,
        payload?.data?.data,
      ].find(Array.isArray) as XboardRecord[] | undefined
      if (
        !orders ||
        orders.some((order) => !order || typeof order !== 'object')
      )
        throw new Error('暂时无法读取订单记录')
      setResourceCache((prev) => ({
        ...prev,
        orders,
      }))
      return orders
    },
    [client, resourceCache.orders, session],
  )

  // A refresh started before payment confirmation may still carry the old
  // entitlements. Wait for it before reading the confirmed order's benefits.
  const refreshAfterPayment = useCallback(async () => {
    const operation = authOperationRef.current
    if (syncRef.current) await syncRef.current
    if (operation !== authOperationRef.current) return false
    return refreshAccount()
  }, [refreshAccount])

  const { payment, beginPayment, manageOrder, clearPayment } = usePayment(
    session,
    client,
    refreshAfterPayment,
    loadOrders,
  )
  useEffect(() => {
    cancelPaymentRef.current = clearPayment
  }, [clearPayment])

  const loadTickets = useCallback(
    async (force = false) => {
      if (!session) return
      if (!force && resourceCache.tickets) return

      const operation = authOperationRef.current
      const tickets = asArray(await client.tickets(session.authData))
      if (operation !== authOperationRef.current) return
      setResourceCache((prev) => ({
        ...prev,
        tickets,
      }))
    },
    [client, resourceCache.tickets, session],
  )

  const loadTicketDetail = useCallback(
    async (id: string, force = false) => {
      if (!session || !id) return
      if (!force && resourceCache.ticketDetails[id]) return

      const operation = authOperationRef.current
      const detail = await client.tickets(session.authData, id)
      if (operation !== authOperationRef.current) return
      setResourceCache((prev) => ({
        ...prev,
        ticketDetails: {
          ...prev.ticketDetails,
          [id]: detail,
        },
      }))
    },
    [client, resourceCache.ticketDetails, session],
  )

  const loadActiveSessions = useCallback(
    async (force = false) => {
      if (!session) return
      if (!force && resourceCache.activeSessions) return

      const activeSessions = asArray(
        await client.activeSessions(session.authData),
      )
      setResourceCache((prev) => ({
        ...prev,
        activeSessions,
      }))
    },
    [client, resourceCache.activeSessions, session],
  )

  const loadTrafficLogs = useCallback(
    async (force = false) => {
      if (!session) return
      if (!force && resourceCache.trafficLogs) return

      const trafficLogs = asArray(await client.trafficLogs(session.authData))
      setResourceCache((prev) => ({
        ...prev,
        trafficLogs,
      }))
    },
    [client, resourceCache.trafficLogs, session],
  )

  const startAuthenticatedSession = useCallback(
    (
      authenticatedClient: XboardApiClient,
      nextSession: XboardSession,
      actionLabel: '登录' | '注册',
    ) => {
      authOperationRef.current += 1
      syncRef.current = null
      setProfileReady(false)
      clearResourceCache()
      setUserInfo(undefined)
      setSubscribeInfo(undefined)
      setServers([])
      setAppConfig(undefined)
      setNotices([])
      setAccountHydrated(false)
      setSession(nextSession)
      saveXboardSession(nextSession)
      // 登录成功后回到正常的账号订阅模式
      setOfflineMode(false)
      saveOfflineMode(false)
      showNotice.success(`${actionLabel}成功，正在后台同步账号与订阅`)
      void syncAccount(
        authenticatedClient,
        nextSession,
        remote.remoteConfig,
        'signin',
      )
    },
    [clearResourceCache, remote.remoteConfig, syncAccount],
  )

  const login = useCallback(
    async (email: string, password: string) => {
      setRefreshing(true)
      setLastError(undefined)
      try {
        const payload = extractAuthPayload(await client.login(email, password))
        const authData = payload.auth_data
        const subscribeToken = extractSubscribeToken(payload)

        if (!authData) {
          throw new Error('登录响应缺少 auth_data')
        }

        const nextSession: XboardSession = {
          authData,
          subscribeToken,
          isAdmin: Boolean(payload.is_admin),
          email,
          loggedInAt: Date.now(),
        }
        startAuthenticatedSession(client, nextSession, '登录')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setLastError(message)
        showNotice.error(message)
        setRefreshing(false)
        throw error
      }
    },
    [client, startAuthenticatedSession],
  )

  const register = useCallback(
    async (payload: Record<string, unknown>) => {
      setRefreshing(true)
      setLastError(undefined)
      try {
        const authPayload = extractAuthPayload(await client.register(payload))
        const authData = authPayload.auth_data
        const subscribeToken = extractSubscribeToken(authPayload)

        if (!authData) {
          throw new Error('注册响应缺少 auth_data')
        }

        const nextSession: XboardSession = {
          authData,
          subscribeToken,
          isAdmin: Boolean(authPayload.is_admin),
          email: String(payload.email ?? ''),
          loggedInAt: Date.now(),
        }
        startAuthenticatedSession(client, nextSession, '注册')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setLastError(message)
        showNotice.error(message)
        setRefreshing(false)
        throw error
      }
    },
    [client, startAuthenticatedSession],
  )

  useEffect(() => {
    let cancelled = false
    const operation = authOperationRef.current
    const stored = readXboardSession()
    void refreshRemoteConfig(true)
      .then((next) => {
        if (cancelled) return
        const api = buildClient(next)
        void loadPublicBootstrap(api)
          .then((bootstrap) => {
            if (!cancelled)
              setRemote((prev) =>
                prev.fetchedAt === next.fetchedAt
                  ? { ...prev, bootstrap }
                  : prev,
              )
          })
          .catch(() => undefined)
        if (stored && operation === authOperationRef.current) {
          void syncAccount(api, stored, next.remoteConfig, 'startup')
        }
      })
      .catch(() => {
        if (!cancelled && stored && operation === authOperationRef.current) {
          setRefreshing(false)
          setLastError('暂时无法连接服务，请检查网络后重试')
        }
      })
    return () => {
      cancelled = true
    }
  }, [refreshRemoteConfig, syncAccount])

  const value = useMemo(
    () => ({
      remote,
      client,
      session,
      userInfo,
      subscribeInfo,
      servers,
      appConfig,
      notices,
      resourceCache,
      booting: false,
      refreshing,
      accountHydrated,
      profileReady,
      payment,
      beginPayment,
      manageOrder,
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
    }),
    [
      accountHydrated,
      appConfig,
      client,
      profileReady,
      payment,
      beginPayment,
      manageOrder,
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
      subscribeInfo,
      userInfo,
    ],
  )

  return (
    <XboardContext value={value}>
      <DelayDisplayContext value={delayDisplay}>{children}</DelayDisplayContext>
    </XboardContext>
  )
}
