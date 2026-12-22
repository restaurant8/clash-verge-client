import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'

import { useListen } from '@/hooks/use-listen'
import { useNodeGroups } from '@/hooks/use-node-groups'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useVerge } from '@/hooks/use-verge'
import { useAiMode } from '@/providers/ai-mode-context'
import {
  useAppRefreshers,
  useSystemData,
  useClashConfigData,
} from '@/providers/app-data-context'
import { useXboard } from '@/providers/xboard-context'
import { getRunningMode, getVergeConfig, startCore } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { queryClient } from '@/services/query-client'
import { accountState } from '@/services/xboard/account-state'
import {
  AUTO_CONNECT_KEY,
  CONNECTED_AT_KEY,
  enableIfFree,
} from '@/services/xboard/connection'
import { formatBytes } from '@/services/xboard/format'

// Mounted once for the entire session. No automatic switches after a manual
// disconnect. On wake, re-read the saved intent before attempting recovery.
export function NetworkMonitor() {
  const {
    session,
    subscribeInfo,
    servers,
    profileReady,
    refreshing,
    lastError,
    offlineMode,
  } = useXboard()
  const { mode, group, pending, incomplete } = useNodeGroups()
  const { ready: aiReady } = useAiMode()
  const { sysproxy } = useSystemData()
  const { clashConfig } = useClashConfigData()
  const { verge } = useVerge()
  const { indicator, toggleSystemProxy } = useSystemProxyState()
  const { refreshProxy, refreshClashConfig } = useAppRefreshers()
  const { addListener } = useListen()
  const navigate = useNavigate()
  const tryAutoRef = useRef(true)
  const node = (session ? profileReady : offlineMode) ? group?.now || '' : ''
  const total = Number(subscribeInfo?.transfer_enable)
  const left =
    total - Number(subscribeInfo?.u ?? 0) - Number(subscribeInfo?.d ?? 0)
  const remaining =
    total > 0 && !lastError ? '剩余 ' + formatBytes(Math.max(left, 0)) : ''
  const active = indicator || !!clashConfig?.tun?.enable
  useEffect(() => {
    if (active) {
      if (!sessionStorage.getItem(CONNECTED_AT_KEY))
        sessionStorage.setItem(CONNECTED_AT_KEY, String(Date.now()))
    } else if (sysproxy && clashConfig)
      sessionStorage.removeItem(CONNECTED_AT_KEY)
  }, [active, sysproxy, clashConfig])
  useEffect(() => {
    const timer = setTimeout(
      () =>
        void invoke('set_tray_summary', { node, remaining }).catch(() => {}),
      250,
    )
    return () => clearTimeout(timer)
  }, [node, remaining])
  useEffect(() => {
    const setup = addListener<string>(
      'muacloud://prepare-tun',
      ({ payload }) => {
        if (
          (session || offlineMode) &&
          (payload === 'install' || payload === 'restart')
        )
          navigate('/settings', { state: { tunSetup: payload } })
      },
    )
    const cleanup = addListener('muacloud://show-nodes', () =>
      navigate(session ? '/nodes' : offlineMode ? '/proxies' : '/'),
    )
    return () => {
      void cleanup.then((stop) => stop()).catch(() => {})
      void setup.then((stop) => stop()).catch(() => {})
    }
  }, [session, offlineMode, addListener, navigate])
  useEffect(() => {
    if (!tryAutoRef.current) return
    if (
      !session ||
      active ||
      localStorage.getItem(AUTO_CONNECT_KEY) !== '1' ||
      verge?.enable_tun_mode ||
      verge?.enable_system_proxy ||
      lastError
    ) {
      tryAutoRef.current = false
      return
    }
    if (
      refreshing ||
      !aiReady ||
      pending ||
      !verge ||
      !sysproxy ||
      !profileReady ||
      !group?.now
    )
      return
    tryAutoRef.current = false
    if (
      mode !== 'direct' &&
      accountState(subscribeInfo, servers.length) === 'available'
    ) {
      void enableIfFree(toggleSystemProxy).catch(() => {
        void queryClient.invalidateQueries({ queryKey: ['getVergeConfig'] })
        showNotice.info('自动连接未完成，请检查系统代理或运行网络诊断')
      })
    }
  }, [
    session,
    active,
    mode,
    group,
    verge,
    sysproxy,
    refreshing,
    profileReady,
    lastError,
    subscribeInfo,
    servers,
    aiReady,
    pending,
    toggleSystemProxy,
  ])

  // A successful HTTP response can still contain an empty initial snapshot.
  // Retry a few times after the profile is ready, never poll on every click.
  const attemptsRef = useRef(0)
  const waiting =
    !!session && profileReady && (!group || incomplete) && mode !== 'direct'
  useEffect(() => {
    if (!waiting) {
      attemptsRef.current = 0
      return
    }
    if (pending) return
    let disposed = false
    let timer = 0
    const retry = (attempt: number) => {
      if (disposed || attempt >= 2) return
      timer = window.setTimeout(
        async () => {
          attemptsRef.current = attempt + 1
          await Promise.allSettled([refreshProxy(), refreshClashConfig()])
          retry(attempt + 1)
        },
        1000 * 2 ** attempt,
      )
    }
    retry(attemptsRef.current)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [waiting, pending, refreshProxy, refreshClashConfig])
  useEffect(() => {
    if (!session && !offlineMode) return
    let cancelled = false
    let running = false
    let last = Date.now()
    let lastAttempt = 0
    const recover = async () => {
      if (running || cancelled || Date.now() - lastAttempt < 5000) return
      running = true
      lastAttempt = Date.now()
      try {
        const config = await getVergeConfig()
        if (cancelled) return
        if (config.enable_system_proxy || config.enable_tun_mode) {
          if ((await getRunningMode()) === 'NotRunning' && !cancelled)
            await startCore()
        }
        if (cancelled) return
        await Promise.all([
          refreshClashConfig(),
          refreshProxy(),
          ...['getSystemProxy', 'getAutotemProxy', 'getVergeConfig'].map(
            (key) => queryClient.invalidateQueries({ queryKey: [key] }),
          ),
        ])
      } catch {
        if (!cancelled)
          showNotice.info('网络状态未能恢复，可在首页运行网络诊断')
      } finally {
        running = false
      }
    }
    const check = () => {
      const now = Date.now()
      if (now - last > 30000) void recover()
      last = now
    }
    const timer = setInterval(check, 10000)
    window.addEventListener('online', recover)
    document.addEventListener('visibilitychange', check)
    return () => {
      cancelled = true
      window.removeEventListener('online', recover)
      document.removeEventListener('visibilitychange', check)
      clearInterval(timer)
    }
  }, [session, offlineMode, refreshClashConfig, refreshProxy])
  return null
}
