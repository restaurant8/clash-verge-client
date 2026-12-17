import { RefreshRounded } from '@mui/icons-material'
import { Box, Button, CircularProgress } from '@mui/material'
import { useLockFn } from 'ahooks'
import { useMemo, useState } from 'react'

import { ProxyGroups } from '@/components/proxy/proxy-groups'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty } from '@/components/xboard/xboard-primitives'
import {
  useAppRefreshers,
  useClashConfigData,
  useProxiesData,
} from '@/providers/app-data-context'
import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'

const VALID_MODES = new Set(['rule', 'global', 'direct'])

const NodesPage = () => {
  const { session, connect, refreshing } = useXboard()
  const { clashConfig } = useClashConfigData()
  const { isProxiesPending } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const [refreshingNodes, setRefreshingNodes] = useState(false)

  const mode = useMemo(() => {
    const normalized = clashConfig?.mode?.toLowerCase() || 'rule'
    return VALID_MODES.has(normalized) ? normalized : 'rule'
  }, [clashConfig?.mode])

  const refreshNodes = useLockFn(async () => {
    setRefreshingNodes(true)
    try {
      try {
        await connect()
      } catch {
        // The account provider reports subscription and authentication errors.
        return
      }
      await refreshProxy()
      showNotice.success('线路已更新')
    } catch {
      showNotice.error('无法读取线路，请稍后重试')
    } finally {
      setRefreshingNodes(false)
    }
  })

  if (!session) {
    return (
      <XboardPage title="线路">
        <XboardEmpty
          title="请先登录"
          description="登录后才能查看和切换线路。"
        />
      </XboardPage>
    )
  }

  return (
    <XboardPage
      title="线路"
      subtitle="点击线路即可切换。右侧数字越小，通常响应越快。"
      action={
        <Button
          variant="outlined"
          startIcon={
            refreshingNodes || refreshing || isProxiesPending ? (
              <CircularProgress color="inherit" size={16} />
            ) : (
              <RefreshRounded />
            )
          }
          disabled={refreshingNodes || refreshing || isProxiesPending}
          onClick={() => void refreshNodes()}
        >
          刷新线路
        </Button>
      }
    >
      <Box
        sx={{
          height: 'calc(100% - 80px)',
          minHeight: 300,
          mx: -1,
          '& [role="list"]': { borderRadius: '14px' },
        }}
      >
        <ProxyGroups
          mode={mode}
          defaultOpenFirst
          hideGroupNames={['自动选择', '故障转移']}
          hideGroupTypes={['URLTest', 'Fallback']}
        />
      </Box>
    </XboardPage>
  )
}

export default NodesPage
