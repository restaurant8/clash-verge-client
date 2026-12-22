import { useLocalStorageState, useLockFn, useMemoizedFn } from 'ahooks'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { useAutomaticExit } from '@/hooks/use-automatic-exit'
import { useNodeGroups } from '@/hooks/use-node-groups'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import delayManager, { isDelayTimeout } from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import { queryClient } from '@/services/query-client'
import { aiNodeFilter, chooseAiNode } from '@/services/xboard/ai-mode'
import { isHighRate, readCore } from '@/services/xboard/nodes'

import { AiModeContext } from './ai-mode-context'
import {
  useAppRefreshers,
  useLiveProxyView,
  useProxiesData,
} from './app-data-context'
import { useXboard } from './xboard-context'

type ProxyView = { global: IProxyGroupItem; groups: IProxyGroupItem[] }

function findGroup(view: ProxyView | undefined, name: string) {
  return name === 'GLOBAL'
    ? view?.global
    : view?.groups.find((item) => item.name === name)
}

type Preference = {
  uid: string
  previous: { group: string; node: string }[]
}

// One controller for the home screen, startup auto-connect and both node views.
// Temporary choices leave the profile's ordinary selection intact.
export function AiModeProvider({ children }: { children: ReactNode }) {
  const { uid, group, pending, mode } = useNodeGroups()
  const { session, remote, profileReady, refreshing, offlineMode } = useXboard()
  const { proxies } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const { changeProxy } = useProxySelection()
  const { verge } = useVerge()
  const timeout = verge?.default_latency_timeout || 10000
  const exclusions = remote.remoteConfig.ai_excluded_regions
  const eligible = useMemo(() => aiNodeFilter(exclusions), [exclusions])
  const [pref, save] = useLocalStorageState<Preference | undefined>(
    'muacloud.ai-mode',
    {
      onError: () => showNotice.info('未能保存 AI 模式设置'),
    },
  )
  const enabled =
    !!session && !!uid && pref?.uid === uid && Array.isArray(pref.previous)
  const [busy, setBusy] = useState(false)
  const [prepared, setPrepared] = useState('')
  const [untested, setUntested] = useState('')
  const [backup, setBackup] = useState('')
  const [failure, setFailure] = useState('')
  const [empty, setEmpty] = useState(false)
  const scope = JSON.stringify([uid, group?.name])
  const attempt = JSON.stringify([scope, exclusions])
  const current = enabled && group?.all.find((node) => node.name === group.now)
  const delay = current ? delayManager.getDelayFix(current, group.name) : -1
  const valid =
    !!current && eligible(current) && !isDelayTimeout(delay, timeout)
  // If startup had no samples, rank the exits once the core supplies them.
  // A later manual choice stays put while it remains eligible.
  const rerank = untested === group?.now && delay > 0
  const waitingForProfile = !!session && !!pref?.uid && !uid
  const ordinary = useAutomaticExit(
    uid,
    !enabled &&
      !pending &&
      !refreshing &&
      (session ? profileReady : offlineMode)
      ? group
      : undefined,
    timeout,
  )
  const recovering =
    enabled && !!backup && backup === group?.now && prepared === scope
  useLiveProxyView(recovering ? 'list' : false)
  const ready = !enabled
    ? !waitingForProfile && ordinary.ready
    : !busy && valid && prepared === scope && !rerank
  const remember = useMemoizedFn((target: IProxyGroupItem) => {
    setBackup('')
    setUntested('')
    if (
      !enabled ||
      !target.now ||
      pref.previous.some((item) => item.group === target.name)
    )
      return
    save({
      ...pref,
      previous: [...pref.previous, { group: target.name, node: target.now }],
    })
  })

  const switchTo = useMemoizedFn(
    async (target: IProxyGroupItem, name: string) => {
      if (target.now === name) return true
      if (!(await readCore(changeProxy(target.name, name, target.now, true))))
        return false
      // A read already in flight can still contain the old exit. Read back
      // at most twice, without repeating the actual switch.
      for (let i = 0; i < 2; i++) {
        const result = await refreshProxy()
        if (result.isError) return false
        if (findGroup(result.data, target.name)?.now === name) return true
      }
      return false
    },
  )

  const apply = useMemoizedFn(
    async (target: IProxyGroupItem, node: IProxyItem) => {
      remember(target)
      setBackup(isHighRate(node.name) ? node.name : '')
      setEmpty(false)
      setUntested(
        delayManager.getDelayFix(node, target.name) < 0 ? node.name : '',
      )
      if (target.now === node.name) {
        setPrepared(scope)
        return
      }
      setBusy(true)
      try {
        if (!(await switchTo(target, node.name))) throw new Error()
        setPrepared(scope)
      } catch {
        setFailure(attempt)
      } finally {
        setBusy(false)
      }
    },
  )

  useEffect(() => {
    if (
      !enabled ||
      busy ||
      (ready && !recovering) ||
      pending ||
      refreshing ||
      !profileReady ||
      !group?.now ||
      failure === attempt
    )
      return
    const controller = new AbortController()
    void chooseAiNode(
      group,
      eligible,
      (node, name) => delayManager.getDelayFix(node, name),
      timeout,
      controller.signal,
    ).then((node) => {
      // The query can already have a newer snapshot before React paints it.
      // Never apply an index computed from the previous list.
      const latest = queryClient.getQueryData<ProxyView>(['getProxies'])
      if (controller.signal.aborted || findGroup(latest, group.name) !== group)
        return
      if (ready && (!node || isHighRate(node.name))) return
      if (node) void apply(group, node)
      else setEmpty(true)
    })
    return () => controller.abort()
  }, [
    enabled,
    busy,
    ready,
    recovering,
    pending,
    refreshing,
    profileReady,
    group,
    failure,
    attempt,
    eligible,
    timeout,
    apply,
  ])

  const retry = useMemoizedFn(() => {
    ordinary.retry()
    setFailure('')
    setEmpty(false)
    void refreshProxy()
  })
  const toggle = useLockFn(async () => {
    if (busy) return
    setFailure('')
    setPrepared('')
    setBackup('')
    setUntested('')
    setEmpty(false)
    if (!enabled) {
      if (mode === 'direct' || !uid || !profileReady || !group?.now) {
        showNotice.info(
          mode === 'direct'
            ? '请先切换至规则或全局模式'
            : '请先等待节点加载完成',
        )
        return
      }
      save({ uid, previous: [] })
      return
    }
    setBusy(true)
    try {
      for (const { group: name, node } of pref.previous) {
        const target = findGroup(proxies, name)
        if (!target?.all.some((item) => item.name === node)) continue
        if (!(await switchTo(target, node))) throw new Error()
      }
    } catch {
      showNotice.info('AI 模式已关闭，未能恢复原节点，请手动选择')
    } finally {
      save(undefined)
      setBusy(false)
    }
  })

  const message = ordinary.failed
    ? '未能切换到普通倍率节点，请重试或手动选择节点'
    : !enabled || ready || busy || mode === 'direct'
      ? ''
      : failure === attempt
        ? 'AI 节点切换失败，请重试或关闭 AI 模式'
        : empty
          ? '没有符合条件的 AI 节点，请更新节点或关闭 AI 模式'
          : ''
  const value = useMemo(
    () => ({
      enabled,
      ready,
      busy,
      message,
      eligible,
      toggle,
      remember,
      retry,
    }),
    [enabled, ready, busy, message, eligible, toggle, remember, retry],
  )
  return <AiModeContext value={value}>{children}</AiModeContext>
}
