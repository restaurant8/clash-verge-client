import { useLocalStorageState, useLockFn } from 'ahooks'
import { useEffect, useMemo, useState } from 'react'
import { selectNodeForGroup, unfixedProxy } from 'tauri-plugin-mihomo-api'

import {
  useAppRefreshers,
  useLiveProxyView,
  useProxiesData,
} from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import { queryClient } from '@/services/query-client'
import {
  activeAutomaticGroup,
  automaticTarget,
  isHighRate,
  readCore,
} from '@/services/xboard/nodes'

import { useProfiles } from './use-profiles'

// An automatic group may sit below GLOBAL and another selector. Only adjust
// that group's active member, never a manual choice or the saved profile.
export function useAutomaticExit(
  uid: string,
  root: IProxyGroupItem | undefined,
  timeout: number,
) {
  const { proxies } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const { current } = useProfiles()
  // The core may restore "fixed" across restarts. Remember which overrides
  // belong to us, so an automatic choice never becomes a manual lock.
  const [pins, setPins] = useLocalStorageState<Record<string, string>>(
    'muacloud.automatic-exits',
    { defaultValue: {} },
  )
  const [failed, setFailed] = useState('')
  const group = useMemo(
    () => activeAutomaticGroup(root, proxies?.groups ?? []),
    [root, proxies],
  )
  const key = JSON.stringify([uid, group?.name])
  const manual = current?.selected?.find((item) => item.name === group?.name)
  const owned =
    group?.fixed && manual?.now === group.fixed ? undefined : pins?.[key]
  const monitor = useMemo(
    () =>
      !!group &&
      (!group.fixed || group.fixed === owned) &&
      group.all.some((node) => isHighRate(node.name)),
    [group, owned],
  )
  useLiveProxyView(monitor ? 'list' : false)
  const target = useMemo(
    () =>
      group &&
      automaticTarget(
        group,
        owned,
        (node, name) => delayManager.getDelayFix(node, name),
        timeout,
        monitor,
      ),
    [group, owned, timeout, monitor],
  )
  const request = JSON.stringify([key, target])
  const apply = useLockFn(async () => {
    if (!group || target === undefined || failed === request) return
    // The refreshed selection can reach the shared cache before the screen
    // renders it. Do not send another switch from the old snapshot.
    if (queryClient.getQueryData(['getProxies']) !== proxies) return
    try {
      await readCore(
        target
          ? selectNodeForGroup(group.name, target)
          : unfixedProxy(group.name),
      )
      setPins((prev) => {
        const next = { ...prev }
        if (target) next[key] = target
        else delete next[key]
        return next
      })
      for (let i = 0; i < 2; i++) {
        const result = await refreshProxy()
        if (result.isError) break
        const updated = result.data?.groups.find(
          (item: IProxyGroupItem) => item.name === group.name,
        )
        if (updated && (target ? updated.now === target : !updated.fixed)) {
          setFailed('')
          return
        }
      }
    } catch {
      // A failed switch must not be retried every time a snapshot arrives.
    }
    setFailed(request)
  })
  useEffect(() => {
    if (target !== undefined) void apply()
  }, [apply, target, group, failed])
  return {
    ready: target === undefined,
    failed: target !== undefined && failed === request,
    retry: () => setFailed(''),
  }
}
