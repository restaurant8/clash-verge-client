import {
  CheckCircleRounded,
  SpeedRounded,
  StarRounded,
  StarBorderRounded,
  SearchRounded,
  AutoAwesomeRounded,
  MyLocationRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  IconButton,
  TextField,
  InputAdornment,
  Stack,
  Typography,
  Tooltip,
  LinearProgress,
  MenuItem,
} from '@mui/material'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useLockFn } from 'ahooks'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { delayGroup } from 'tauri-plugin-mihomo-api'

import { useNodeGroups, groupKey } from '@/hooks/use-node-groups'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import { useAiMode } from '@/providers/ai-mode-context'
import {
  useAppRefreshers,
  useLiveProxyView,
} from '@/providers/app-data-context'
import { useDelayDisplay } from '@/providers/delay-display-context'
import delayManager, { isDelayTimeout } from '@/services/delay'
import { showNotice } from '@/services/notice-service'
import {
  bestAvailable,
  indexNodes,
  isSelectable,
  isStrategy,
  isAutomatic,
} from '@/services/xboard/nodes'

function useNames(key: string) {
  const [names, setNames] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
      return Array.isArray(saved)
        ? saved.filter((v) => typeof v === 'string')
        : []
    } catch {
      return []
    }
  })
  return [
    names,
    (next: string[]) => {
      setNames(next)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        showNotice.error('本地空间不足，未能保存偏好')
      }
    },
  ] as const
}

export function NodeBrowser({ onSelect }: { onSelect?: () => void }) {
  useLiveProxyView()
  const { groups, group, uid } = useNodeGroups()
  const { enabled, toggle, busy } = useAiMode()
  const [choice, setChoice] = useState('')
  const selected = groups.find((g) => g.name === choice) ?? group
  if (!selected) return <Typography>当前没有可手动切换的线路</Typography>
  return (
    <Stack spacing={1.5} sx={{ height: '100%', minHeight: 0 }}>
      {enabled && (
        <Stack
          direction="row"
          spacing={1}
          sx={{ color: 'primary.main', alignItems: 'center' }}
        >
          <AutoAwesomeRounded sx={{ fontSize: 16 }} />
          <Typography variant="body2" sx={{ flex: 1 }}>
            AI 模式已开启，仅显示符合条件的节点
          </Typography>
          <Button size="small" disabled={busy} onClick={toggle}>
            关闭 AI 模式
          </Button>
        </Stack>
      )}
      {groups.length > 1 && (
        <TextField
          select
          size="small"
          label="线路组"
          value={selected.name}
          onChange={(e) => setChoice(e.target.value)}
        >
          {groups.map((g) => (
            <MenuItem key={g.name} value={g.name}>
              {g.name}
            </MenuItem>
          ))}
        </TextField>
      )}
      <GroupList
        key={uid + ':' + selected.name}
        uid={uid}
        group={selected}
        onSelect={onSelect}
      />
    </Stack>
  )
}

function GroupList({
  uid,
  group,
  onSelect,
}: {
  uid: string
  group: IProxyGroupItem
  onSelect?: () => void
}) {
  const { refreshProxy } = useAppRefreshers()
  const { enabled, eligible, remember, busy } = useAiMode()
  const accept = enabled ? eligible : isSelectable
  const { latencyLabel, sortByDelay } = useDelayDisplay()
  const { verge } = useVerge()
  const timeout = verge?.default_latency_timeout || 10000
  const [favorites, saveFavorites] = useNames('muacloud.favorites:' + uid)
  const [recent, saveRecent] = useNames('muacloud.recent:' + uid)
  const [query, setQuery] = useState('')
  const search = useDeferredValue(query.trim().toLowerCase())
  const [filter, setFilter] = useState('全部')
  const [preferredRegion, setPreferredRegion] = useState('')
  const [sortOverride, setSortOverride] = useState<boolean>()
  const sort = sortOverride ?? filter !== '最近使用'
  const [testing, setTesting] = useState('')
  const [switching, setSwitching] = useState('')

  const parentRef = useRef<HTMLDivElement>(null)
  const { changeProxy } = useProxySelection({
    onSuccess: () => {
      try {
        localStorage.setItem(groupKey(uid), group.name)
        window.dispatchEvent(new Event('muacloud-group-changed'))
      } catch {
        showNotice.info('当前线路偏好无法保存')
      }
      saveRecent(
        [
          switchingRef.current,
          ...recent.filter((x) => x !== switchingRef.current),
        ].slice(0, 12),
      )
      void refreshProxy().finally(() => setSwitching(''))
      onSelect?.()
    },
    onError: () => {
      setSwitching('')
      showNotice.error('切换失败，请刷新节点后重试')
    },
  })
  const switchingRef = useRef('')
  const choose = (name: string) => {
    if (switching || busy) return
    if (indexed?.group !== group || enabled) {
      const candidate = group.all.find(
        (node) => node.name === name && accept(node),
      )
      if (!candidate) {
        showNotice.info('线路已更新，请重新选择')
        return
      }
      if (
        enabled &&
        isDelayTimeout(delayManager.getDelayFix(candidate, group.name), timeout)
      ) {
        showNotice.info('该节点已超时，请重新测速或选择其他节点')
        return
      }
    }
    if (name === group.now) {
      remember(group)
      try {
        localStorage.setItem(groupKey(uid), group.name)
        window.dispatchEvent(new Event('muacloud-group-changed'))
      } catch {
        showNotice.info('当前线路偏好无法保存')
      }
      void refreshProxy()
      onSelect?.()
      return
    }
    switchingRef.current = name
    setSwitching(name)
    remember(group)
    void changeProxy(group.name, name, group.now, enabled)
  }
  const test = useLockFn(async (name?: string) => {
    setTesting(name || '*')
    try {
      if (group.testUrl) delayManager.setUrl(group.name, group.testUrl)
      if (name) await delayManager.checkDelay(name, group.name, timeout)
      else {
        // Issue one native group check instead of thousands of simultaneous IPC calls.
        const results = await delayGroup(
          group.name,
          delayManager.getUrl(group.name),
          timeout,
          true,
        )
        let count = 0
        for (const node of group.all) {
          if (++count % 400 === 0)
            await new Promise((resolve) => window.setTimeout(resolve, 0))
          if (!isStrategy(node.type) && isSelectable(node))
            delayManager.setDelay(
              node.name,
              group.name,
              results[node.name] ?? 0,
            )
        }
      }
      await refreshProxy()
    } catch {
      showNotice.error('测速未完成，请稍后再试')
    } finally {
      setTesting('')
    }
  })
  const [indexed, setIndexed] = useState<{
    group: IProxyGroupItem
    accept: typeof accept
    rows: NonNullable<Awaited<ReturnType<typeof indexNodes>>>
  }>()
  useEffect(() => {
    const controller = new AbortController()
    void indexNodes(
      group,
      (node, name) => delayManager.getDelayFix(node, name),
      controller.signal,
      accept,
    ).then((rows) => {
      if (rows && !controller.signal.aborted)
        setIndexed({ group, accept, rows })
    })
    return () => controller.abort()
  }, [group, accept])
  const rows = useMemo(
    () => (indexed?.accept === accept ? indexed.rows : []),
    [indexed, accept],
  )
  const areas = useMemo(
    () => Array.from(new Set(rows.map((r) => r.region))),
    [rows],
  )
  const region = areas.includes(preferredRegion) ? preferredRegion : ''
  const saved = useMemo(() => new Set(favorites), [favorites])
  const best = useMemo(() => bestAvailable(rows, timeout), [rows, timeout])
  const auto = rows.find((r) => isAutomatic(r.node.type))
  const shown = useMemo(() => {
    if (!region && !search && !sort && filter === '全部') return rows
    const result = rows.filter(
      ({ node, region: area }) =>
        (!region || region === area) &&
        (!search || (node.name + ' ' + area).toLowerCase().includes(search)) &&
        (filter === '全部' ||
          (filter === '收藏'
            ? saved.has(node.name)
            : recent.includes(node.name))),
    )
    if (sort)
      return sortByDelay(
        result,
        timeout,
        (row) => row.delay,
        (row) => row.node,
      )
    if (filter === '最近使用')
      result.sort(
        (a, b) => recent.indexOf(a.node.name) - recent.indexOf(b.node.name),
      )
    return result
  }, [rows, filter, region, search, saved, recent, sort, timeout, sortByDelay])
  const virtual = useVirtualizer({
    count: shown.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 54,
    overscan: 4,
  })
  useEffect(() => {
    parentRef.current?.scrollTo(0, 0)
  }, [filter, region, search, sort, accept])
  if (!indexed || indexed.accept !== accept)
    return (
      <Stack
        role="status"
        spacing={1.5}
        sx={{ my: 'auto', p: 4, alignItems: 'center' }}
      >
        <LinearProgress sx={{ width: 160 }} />
        <Typography variant="body2" color="text.secondary">
          正在整理节点…
        </Typography>
      </Stack>
    )
  const locate = () => {
    const index = shown.findIndex((r) => r.node.name === group.now)
    if (index >= 0) virtual.scrollToIndex(index, { align: 'center' })
    else showNotice.info('当前筛选结果中没有已选节点')
  }
  return (
    <>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: 'center', position: 'relative' }}
      >
        <TextField
          size="small"
          placeholder="搜索节点或地区"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          sx={{ flex: 1 }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRounded fontSize="small" />
                </InputAdornment>
              ),
            },
          }}
        />
        <TextField
          select
          size="small"
          value={region}
          onChange={(e) => setPreferredRegion(e.target.value)}
          sx={{ minWidth: 124 }}
          slotProps={{
            select: {
              displayEmpty: true,
              inputProps: { 'aria-label': '筛选地区' },
            },
          }}
        >
          <MenuItem value="">所有地区</MenuItem>
          {areas.map((a) => (
            <MenuItem key={a} value={a}>
              {a}
            </MenuItem>
          ))}
        </TextField>
        <Button
          variant="outlined"
          onClick={() => void test()}
          disabled={!!testing}
          startIcon={<SpeedRounded />}
        >
          {testing ? '测速中' : '一键测速'}
        </Button>
        {testing === '*' && (
          <LinearProgress
            sx={{ position: 'absolute', insetInline: 0, bottom: -7, height: 2 }}
          />
        )}
      </Stack>
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: 'center', flexWrap: 'wrap' }}
      >
        {['全部', '收藏', '最近使用'].map((f) => (
          <Button
            size="small"
            key={f}
            color={filter === f ? 'primary' : 'inherit'}
            sx={{ bgcolor: filter === f ? 'action.selected' : undefined }}
            onClick={() => setFilter(f)}
          >
            {f}
          </Button>
        ))}
        <Typography variant="caption" color="text.secondary">
          {shown.length} 项
        </Typography>
        <Box sx={{ flex: 1 }} />
        <Button
          size="small"
          color={sort ? 'primary' : 'inherit'}
          aria-pressed={sort}
          onClick={() => setSortOverride(!sort)}
        >
          {sort ? '延迟 ↑' : '按延迟排序'}
        </Button>
        <Tooltip title="定位当前节点">
          <IconButton size="small" onClick={locate}>
            <MyLocationRounded fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
      {(auto || best) && (
        <Button
          sx={{
            alignSelf: 'flex-start',
            maxWidth: '100%',
            px: 1.5,
            bgcolor: 'action.selected',
          }}
          size="small"
          startIcon={<AutoAwesomeRounded />}
          disabled={busy || !!switching || !!testing}
          onClick={() => choose((auto ?? best)!.node.name)}
        >
          <Typography variant="body2" noWrap>
            {auto
              ? '智能选择 · ' + auto.node.name
              : '推荐低延迟 · ' + best?.node.name}
          </Typography>
        </Button>
      )}
      <Box
        ref={parentRef}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          borderRadius: 3,
          bgcolor: 'background.paper',
          border: '1px solid',
          borderColor: 'divider',
        }}
      >
        {!shown.length && (
          <Typography color="text.secondary" align="center" sx={{ p: 4 }}>
            {enabled && !rows.length
              ? '没有符合条件的节点，请更新节点或关闭 AI 模式'
              : filter === '收藏' && !query
                ? '点击节点旁的星标即可收藏'
                : '没有匹配的节点'}
          </Typography>
        )}
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((v) => {
            const { node, region: area, delay } = shown[v.index]
            const active = group.now === node.name
            const starred = saved.has(node.name)
            return (
              <Box
                data-index={v.index}
                key={node.name}
                sx={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: 'translateY(' + v.start + 'px)',
                  height: 54,
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  px: 1.5,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  bgcolor: active ? 'action.selected' : undefined,
                  boxShadow: active
                    ? 'inset 3px 0 var(--primary-main)'
                    : undefined,
                  '&:hover': { bgcolor: 'action.hover' },
                }}
              >
                <Button
                  color="inherit"
                  disabled={
                    busy ||
                    !!switching ||
                    (enabled && isDelayTimeout(delay, timeout))
                  }
                  aria-pressed={active}
                  onClick={() => choose(node.name)}
                  sx={{
                    minWidth: 0,
                    flex: 1,
                    justifyContent: 'flex-start',
                    height: '100%',
                    textTransform: 'none',
                    gap: 1.5,
                  }}
                >
                  <Box
                    sx={{
                      width: 58,
                      color: active ? 'primary.main' : 'text.secondary',
                      fontSize: 12,
                    }}
                  >
                    {area}
                  </Box>
                  <Typography
                    variant="body2"
                    noWrap
                    sx={{ fontWeight: active ? 700 : 500 }}
                  >
                    {node.name}
                  </Typography>
                  {switching === node.name ? (
                    '切换中'
                  ) : active ? (
                    <CheckCircleRounded fontSize="small" color="primary" />
                  ) : null}
                </Button>
                <Tooltip title="单独测速">
                  <Button
                    size="small"
                    disabled={!!testing}
                    onClick={() => void test(node.name)}
                    sx={{
                      textTransform: 'none',
                      fontVariantNumeric: 'tabular-nums',
                      width: 60,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                      justifyContent: 'flex-end',
                      pr: 1.25,
                      color:
                        delayManager.formatDelayColor(delay, timeout) ||
                        'text.secondary',
                    }}
                  >
                    {testing === node.name
                      ? '测速中'
                      : latencyLabel(delay, timeout, node)}
                  </Button>
                </Tooltip>
                <IconButton
                  size="small"
                  aria-label={(starred ? '取消收藏 ' : '收藏 ') + node.name}
                  onClick={() =>
                    saveFavorites(
                      starred
                        ? favorites.filter((x) => x !== node.name)
                        : [...favorites, node.name],
                    )
                  }
                >
                  {starred ? (
                    <StarRounded color="warning" />
                  ) : (
                    <StarBorderRounded />
                  )}
                </IconButton>
              </Box>
            )
          })}
        </div>
      </Box>
    </>
  )
}
