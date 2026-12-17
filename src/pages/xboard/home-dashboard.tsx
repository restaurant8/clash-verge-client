import {
  AltRouteRounded,
  ArrowForwardRounded,
  ChevronRightRounded,
  HelpOutlineRounded,
  PowerSettingsNewRounded,
  RefreshRounded,
  TuneRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  LinearProgress,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { ClashModeCard } from '@/components/home/clash-mode-card'
import { CurrentNodeSelector } from '@/components/home/current-node-selector'
import ProxyControlSwitches from '@/components/shared/proxy-control-switches'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardPanel } from '@/components/xboard/xboard-primitives'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useSystemState } from '@/hooks/use-system-state'
import { useVerge } from '@/hooks/use-verge'
import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { useXboard } from '@/providers/xboard-context'
import { patchClashMode } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { formatBytes, formatDateTime } from '@/services/xboard/format'

import { getHomeProxyState, getHomeRetryHint, getHomeState } from './home-state'
import { Landscape } from './landscape'

const messages = {
  sync: ['正在同步账户', '正在获取你的套餐和可用线路', '请稍候'],
  ready: ['尚未连接', '点击下方按钮，使用当前线路连接', '一键连接'],
  active: ['已连接', '', '断开连接'],
  staleTun: [
    '网卡代理不可用',
    '请先关闭网卡代理，再使用系统代理',
    '关闭网卡代理',
  ],
  expired: ['套餐已到期', '续费后就能继续使用原来的线路', '去续费'],
  exhausted: ['本期流量已用完', '查看套餐，了解可用的流量选项', '查看套餐'],
  empty: ['欢迎使用 MuaCloud', '先选择一个套餐，开通后即可连接', '选择套餐'],
  retry: ['暂时没有可用线路', '请检查网络后重新获取线路', '重新加载'],
} as const

const shortBytes = (bytes: number) => formatBytes(bytes).replace(/\.00 /, ' ')

export default function HomeDashboard() {
  const account = useXboard()
  const { session, subscribeInfo, refreshing, refreshAccount, connect } =
    account
  const { status, used, total, expiration, hasPlan } = getHomeState(account)
  const navigate = useNavigate()
  const { verge, patchVerge, mutateVerge } = useVerge()
  const { isTunModeAvailable } = useSystemState()
  const { indicator, toggleSystemProxy, invalidateProxyState } =
    useSystemProxyState()
  const { clashConfig } = useClashConfigData()
  const { refreshClashConfig } = useAppRefreshers()
  const [advanced, setAdvanced] = useState(false)
  const [pending, setPending] = useState('')
  const [failure, setFailure] = useState('')
  const currentSessionRef = useRef(session?.authData)
  useEffect(() => {
    currentSessionRef.current = session?.authData
    return () => {
      currentSessionRef.current = undefined
    }
  }, [session?.authData])

  const tun = Boolean(verge?.enable_tun_mode)
  const proxy = getHomeProxyState(indicator, tun, isTunModeAvailable)
  const { active } = proxy
  const direct = clashConfig?.mode?.toLowerCase() === 'direct'
  const canDisconnect = active || proxy.needsTunReset
  const step = active ? 'active' : proxy.needsTunReset ? 'staleTun' : status
  const [title, hint, label] = messages[step]
  const proxyAction = canDisconnect || step === 'ready'
  const waiting =
    Boolean(pending) ||
    step === 'sync' ||
    (!canDisconnect && (refreshing || (step === 'ready' && !verge)))
  const ready = status === 'ready'
  const hasTraffic =
    total > 0 && account.accountHydrated && !subscribeInfo?.error
  const remaining = Math.max(0, total - used)

  const connectionHint = () => {
    if (failure) return failure
    if (step === 'staleTun') return hint
    if (status === 'retry') return getHomeRetryHint(account.lastError)
    if (active && !ready && status !== 'sync')
      return '当前线路不可用，请先断开再检查套餐'
    if (active && direct) return '当前为直连，请在高级设置中切换模式'
    if (direct && ready) return '连接时将切换为智能分流'
    return active ? proxy.hint : hint
  }

  const perform = useLockFn(async () => {
    if (waiting) return
    setFailure('')
    if (step === 'retry') {
      await refreshAccount()
      return
    }
    if (!proxyAction) {
      navigate('/plans')
      return
    }
    setPending(canDisconnect ? '正在断开' : '正在连接')
    try {
      if (canDisconnect) {
        if (tun) {
          await patchVerge({
            enable_tun_mode: false,
            ...(indicator || verge?.enable_system_proxy
              ? { enable_system_proxy: false }
              : {}),
          })
          await invalidateProxyState()
        } else {
          await toggleSystemProxy(false)
        }
        return
      }
      // Loading a subscription (also used by the lines page) doesn't enable the OS proxy.
      try {
        await connect()
      } catch {
        setFailure('连接失败，请检查网络后重试')
        return
      }
      if (
        !currentSessionRef.current ||
        currentSessionRef.current !== session?.authData
      )
        return
      if (direct) {
        await patchClashMode('rule')
        await refreshClashConfig()
      }
      if (currentSessionRef.current === session?.authData)
        await toggleSystemProxy(true)
    } catch {
      mutateVerge()
      await invalidateProxyState()
      const message = canDisconnect
        ? '未能断开，请在高级设置中检查代理开关'
        : '连接失败，请检查系统代理设置'
      setFailure(message)
      showNotice.error(message)
    } finally {
      setPending('')
    }
  })

  return (
    <XboardPage
      title="网络连接"
      action={
        (ready || canDisconnect) && (
          <Button
            color="inherit"
            startIcon={<TuneRounded />}
            onClick={() => setAdvanced(true)}
            disabled={waiting}
          >
            高级设置
          </Button>
        )
      }
    >
      <Stack spacing={1.75} sx={{ maxWidth: 1080, mx: 'auto' }}>
        <Stack
          sx={{
            position: 'relative',
            overflow: 'hidden',
            isolation: 'isolate',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '21px',
            height: ready
              ? 'clamp(234px, calc(100vh - 334px), 465px)'
              : 'clamp(234px, calc(100vh - 265px), 475px)',
            boxShadow: 'var(--panel-shadow)',
            border: '1px solid var(--panel-border-color)',
          }}
        >
          <Landscape />
          <Stack
            sx={{
              position: 'relative',
              alignItems: 'center',
              textAlign: 'center',
              pb: 2,
            }}
          >
            <Typography
              role="status"
              sx={{
                fontSize: 'clamp(24px, 3vw, 31px)',
                fontWeight: 750,
                letterSpacing: '-.5px',
              }}
            >
              {pending || title}
            </Typography>
            <Typography
              variant="body2"
              sx={{
                mt: 0.5,
                color: (theme) =>
                  theme.palette.mode === 'dark' ? '#d1e8ff' : '#3d5a79',
                fontSize: 13,
              }}
            >
              {connectionHint()}
            </Typography>
            <Box sx={{ position: 'relative', mt: 'clamp(21px, 4vh, 38px)' }}>
              <Button
                onClick={() => void perform()}
                variant="contained"
                disabled={waiting}
                sx={{
                  borderRadius: proxyAction ? '50%' : '28px',
                  gap: 0.5,
                  flexDirection: proxyAction ? 'column' : 'row',
                  height: proxyAction ? 'clamp(92px, 15.5vh, 122px)' : 50,
                  width: proxyAction ? 'clamp(92px, 15.5vh, 122px)' : 176,
                  p: 0,
                  fontSize: proxyAction ? 13 : 15,
                  fontWeight: 700,
                  background: active
                    ? 'var(--surface-color)'
                    : 'linear-gradient(150deg,#10aa82,#00725b)',
                  color: active ? 'primary.main' : '#fff',
                  boxShadow:
                    '0 0 0 7px #ffffff78,0 0 0 15px #3b99d81f,0 10px 25px #0c645d36',
                  '&:hover': {
                    transform: 'translateY(-2px)',
                    boxShadow:
                      '0 0 0 8px #ffffff99,0 0 0 17px #21aa8421,0 12px 26px #0c645d45',
                  },
                  '&.Mui-disabled': {
                    color: active ? 'text.primary' : 'white',
                  },
                }}
              >
                {waiting ? (
                  <CircularProgress size={23} color="inherit" />
                ) : proxyAction ? (
                  <PowerSettingsNewRounded sx={{ fontSize: 39 }} />
                ) : step === 'retry' ? (
                  <RefreshRounded />
                ) : null}
                {pending ? '请稍候' : label}
                {!waiting && !proxyAction && step !== 'retry' && (
                  <ArrowForwardRounded fontSize="small" />
                )}
              </Button>
              {proxyAction && (
                <Tooltip
                  title={proxy.help}
                  placement="right"
                  arrow
                  describeChild
                  slotProps={{
                    arrow: { sx: { color: '#193754' } },
                    tooltip: {
                      sx: {
                        fontSize: 13,
                        lineHeight: 1.7,
                        px: 1.5,
                        py: 1,
                        maxWidth: 182,
                        bgcolor: '#193754',
                        borderRadius: '10px',
                      },
                    },
                  }}
                >
                  <IconButton
                    aria-label="连接帮助"
                    aria-disabled={waiting}
                    onClick={() => {
                      if (!waiting) setAdvanced(true)
                    }}
                    size="small"
                    sx={{
                      position: 'absolute',
                      top: '50%',
                      left: 'calc(100% + 21px)',
                      transform: 'translateY(-50%)',
                      color: 'primary.main',
                      bgcolor: 'var(--surface-color)',
                      boxShadow: 'var(--panel-shadow)',
                      '&:hover': { bgcolor: 'background.paper' },
                    }}
                  >
                    <HelpOutlineRounded fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
          </Stack>
        </Stack>
        {ready && (
          <XboardPanel sx={{ py: 2 }}>
            <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
              <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center', minWidth: 100 }}
              >
                <AltRouteRounded color="primary" fontSize="small" />
                <Typography sx={{ fontSize: 15, fontWeight: 650 }}>
                  连接线路
                </Typography>
              </Stack>
              <Box
                sx={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  '& .MuiFormControl-root': { mt: 0 },
                }}
              >
                <CurrentNodeSelector />
              </Box>
              <Button
                endIcon={<ChevronRightRounded />}
                onClick={() => navigate('/nodes')}
              >
                全部线路
              </Button>
            </Stack>
          </XboardPanel>
        )}
        {step !== 'sync' && (
          <XboardPanel sx={{ py: 2 }}>
            <Stack
              direction="row"
              spacing={2}
              sx={{ alignItems: 'center', justifyContent: 'space-between' }}
            >
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography noWrap sx={{ fontWeight: 700, fontSize: 16 }}>
                  {hasPlan
                    ? String(subscribeInfo?.plan?.name || '我的套餐')
                    : status === 'empty'
                      ? '已购买套餐？'
                      : status === 'retry'
                        ? '需要帮助？'
                        : '我的套餐'}
                </Typography>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ mt: 0.4, fontSize: 13 }}
                >
                  {hasPlan && subscribeInfo && !subscribeInfo.error
                    ? expiration
                      ? `${formatDateTime(expiration).slice(0, 10)} 到期`
                      : '不限期'
                    : status === 'empty'
                      ? '支付完成后，刷新账户即可获取线路。'
                      : status === 'retry'
                        ? '多次加载失败时，可以联系客服。'
                        : '可在套餐页查看详情'}
                </Typography>
              </Box>
              {hasTraffic && (
                <Box sx={{ width: '37%' }}>
                  <Stack
                    direction="row"
                    sx={{
                      justifyContent: 'space-between',
                      alignItems: 'baseline',
                      mb: 1,
                    }}
                  >
                    <Typography sx={{ fontSize: 13, fontWeight: 650 }}>
                      剩余 {shortBytes(remaining)}
                    </Typography>
                    <Typography color="text.secondary" variant="caption">
                      共 {shortBytes(total)}
                    </Typography>
                  </Stack>
                  <LinearProgress
                    variant="determinate"
                    value={Math.min(100, (100 * remaining) / total)}
                    color={remaining / total < 0.1 ? 'warning' : 'primary'}
                    sx={{
                      height: 6,
                      borderRadius: '4px',
                      '& span': { borderRadius: '4px' },
                    }}
                  />
                </Box>
              )}
              {status === 'empty' ||
              status === 'expired' ||
              status === 'exhausted' ? (
                <>
                  <Button onClick={() => navigate('/orders')}>查看订单</Button>
                  <Button
                    variant="outlined"
                    onClick={() => void refreshAccount()}
                    disabled={refreshing}
                  >
                    刷新账户
                  </Button>
                </>
              ) : (
                <Button
                  endIcon={<ChevronRightRounded />}
                  onClick={() =>
                    navigate(status === 'retry' ? '/account' : '/plans')
                  }
                >
                  {status === 'retry' ? '查看账户' : '管理套餐'}
                </Button>
              )}
            </Stack>
          </XboardPanel>
        )}
      </Stack>
      <Dialog
        open={advanced}
        onClose={() => setAdvanced(false)}
        fullWidth
        maxWidth="xs"
        aria-labelledby="advanced-title"
      >
        <DialogTitle id="advanced-title">高级设置</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {proxy.guidance}
            </Typography>
            <ProxyControlSwitches
              mode="both"
              noRightPadding
              onError={() =>
                showNotice.error('代理设置保存失败，请检查服务状态后重试')
              }
            />
            <Divider />
            <ClashModeCard />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button variant="contained" onClick={() => setAdvanced(false)}>
            完成
          </Button>
        </DialogActions>
      </Dialog>
    </XboardPage>
  )
}
