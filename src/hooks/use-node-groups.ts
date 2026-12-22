import { useMemo, useSyncExternalStore } from 'react'

import {
  useClashConfigData,
  useProxiesData,
  useRulesData,
} from '@/providers/app-data-context'

import { useClashMode } from './use-clash'
import { useProfiles } from './use-profiles'

export const groupKey = (uid: string) => 'muacloud-selected-proxy-group:' + uid

const listenForGroup = (notify: () => void) => {
  window.addEventListener('muacloud-group-changed', notify)
  return () => window.removeEventListener('muacloud-group-changed', notify)
}
export function useNodeGroups() {
  const { proxies, isProxiesPending } = useProxiesData()
  const { clashConfig, isClashConfigPending } = useClashConfigData()
  const { data: savedMode } = useClashMode(!clashConfig?.mode)
  const { rules } = useRulesData()
  const { current } = useProfiles()
  const uid = current?.uid ?? ''
  const mode = (clashConfig?.mode || savedMode || 'global').toLowerCase()
  const groups = useMemo<IProxyGroupItem[]>(() => {
    if (!proxies || mode === 'direct') return []
    if (mode === 'global')
      return proxies.global?.all?.length ? [proxies.global] : []
    const choices = (proxies.groups as IProxyGroupItem[]).filter(
      (g) => !g.hidden && g.type === 'Selector' && g.all?.length,
    )
    if (
      !choices.length &&
      proxies.global?.all?.length &&
      !proxies.groups.length
    )
      return [proxies.global]
    return choices
  }, [mode, proxies])
  const match = useMemo(() => {
    for (let i = rules.length - 1; i >= 0; i--)
      if (rules[i]?.type?.toUpperCase() === 'MATCH') return rules[i].proxy
    return ''
  }, [rules])
  const saved = useSyncExternalStore(listenForGroup, () => {
    try {
      return localStorage.getItem(groupKey(uid))
    } catch {
      return null
    }
  })
  const group =
    groups.find((g) => g.name === saved) ??
    groups.find((g) => g.name === match) ??
    groups.find((g) => /节点选择|select|proxy/i.test(g.name)) ??
    groups[0]
  return {
    uid,
    mode,
    group,
    groups,
    incomplete: !!proxies?.incomplete,
    pending: isProxiesPending || (isClashConfigPending && !savedMode),
  }
}
