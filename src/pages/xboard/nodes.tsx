import { RefreshRounded } from '@mui/icons-material'
import {
  Box,
  Button,
  Stack,
  Alert,
  CircularProgress,
  Typography,
} from '@mui/material'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { ProxyGroups } from '@/components/proxy/proxy-groups'
import { NodeBrowser } from '@/components/xboard/node-browser'
import { XboardPage } from '@/components/xboard/xboard-page'
import { useNodeGroups } from '@/hooks/use-node-groups'
import { useAppRefreshers } from '@/providers/app-data-context'
import { useXboard } from '@/providers/xboard-context'
import { hideNotice, showNotice } from '@/services/notice-service'
import { accountMessages, accountState } from '@/services/xboard/account-state'

const NodesPage = () => {
  const {
    session,
    refreshAccount,
    refreshing,
    lastError,
    accountHydrated,
    profileReady,
    servers,
    subscribeInfo,
  } = useXboard()
  const { mode, group, pending } = useNodeGroups()
  const { refreshProxy, refreshClashConfig } = useAppRefreshers()
  const [advanced, setAdvanced] = useState(false)
  const updateNoticeRef = useRef<number | undefined>(undefined)
  const navigate = useNavigate()
  const state = accountState(subscribeInfo, servers.length)
  const loading =
    !lastError &&
    (pending || (!profileReady && (refreshing || !accountHydrated)))
  const refresh = async () => {
    if (updateNoticeRef.current !== undefined)
      hideNotice(updateNoticeRef.current)
    if (await refreshAccount()) {
      await refreshClashConfig()
      updateNoticeRef.current = showNotice.success('节点已更新')
    }
  }
  return (
    <XboardPage
      title="节点列表"
      action={
        <Stack spacing={1} direction="row">
          <Button color="inherit" onClick={() => setAdvanced(!advanced)}>
            {advanced ? '返回简洁列表' : '策略组视图'}
          </Button>
          <Button
            variant="outlined"
            startIcon={
              refreshing ? <CircularProgress size={15} /> : <RefreshRounded />
            }
            onClick={() => void refresh()}
            disabled={refreshing || !session}
          >
            {refreshing ? '更新中…' : '更新节点'}
          </Button>
        </Stack>
      }
    >
      <Stack spacing={1.5} sx={{ height: 'calc(100% - 58px)', minHeight: 340 }}>
        {lastError && (
          <Alert severity="warning">
            {lastError}
            {profileReady && group && mode !== 'direct'
              ? '，当前显示上次可用的线路。'
              : ''}
          </Alert>
        )}
        {mode === 'direct' ? (
          <Alert
            severity="info"
            action={<Button onClick={() => navigate('/')}>去首页</Button>}
          >
            直连模式下不使用节点，请切换至规则或全局模式。
          </Alert>
        ) : loading ? (
          <Stack
            role="status"
            spacing={2}
            sx={{ alignItems: 'center', my: 'auto', p: 6 }}
          >
            <CircularProgress size={28} />
            <Typography>正在准备节点，完成后自动显示</Typography>
            <Typography variant="body2" color="text.secondary">
              可以先浏览其他页面
            </Typography>
          </Stack>
        ) : !profileReady ? (
          !lastError && (
            <Alert severity="info">
              {accountMessages[state] || '请点击“更新节点”加载线路'}
            </Alert>
          )
        ) : advanced ? (
          <Box sx={{ flex: 1, minHeight: 0 }}>
            <ProxyGroups mode={mode} defaultOpenFirst />
          </Box>
        ) : group ? (
          <NodeBrowser />
        ) : (
          <Alert
            severity="info"
            action={
              <Button
                onClick={() => {
                  void refreshProxy()
                  void refreshClashConfig()
                }}
              >
                重试
              </Button>
            }
          >
            未读取到可选线路，请重试或查看策略组。
          </Alert>
        )}
      </Stack>
    </XboardPage>
  )
}
export default NodesPage
