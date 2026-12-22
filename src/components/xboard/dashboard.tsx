import {
  PowerSettingsNewRounded,
  TuneRounded,
  ArrowForwardRounded,
  CloseRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  Typography,
  alpha,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router'

import { AiModeSwitch } from '@/components/home/ai-mode-switch'
import { ClashModeCard } from '@/components/home/clash-mode-card'
import { CurrentNodeSelector } from '@/components/home/current-node-selector'
import { ProxyTunCard } from '@/components/home/proxy-tun-card'
import { useNodeGroups } from '@/hooks/use-node-groups'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useVerge } from '@/hooks/use-verge'
import { useAiMode } from '@/providers/ai-mode-context'
import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'
import { queryClient } from '@/services/query-client'
import { accountState, accountMessages } from '@/services/xboard/account-state'
import { CONNECTED_AT_KEY, enableIfFree } from '@/services/xboard/connection'
import { formatBytes, formatDateTime } from '@/services/xboard/format'

import { NetworkDiagnostics } from './network-diagnostics'
import { XboardPanel } from './xboard-primitives'

function Elapsed() {
  const [since] = useState(
    () => Number(sessionStorage.getItem(CONNECTED_AT_KEY)) || Date.now(),
  )
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <>
      {[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':')}
    </>
  )
}

function Usage() {
  const {
    subscribeInfo: info,
    accountHydrated,
    lastError,
    userInfo,
    session,
    servers,
  } = useXboard()
  const navigate = useNavigate()
  const total = Number(info?.transfer_enable)
  const used = Number(info?.u ?? 0) + Number(info?.d ?? 0)
  const remaining = Math.max(0, total - used)
  const expires = Number(info?.expired_at)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [])
  const days = Math.ceil(
    ((expires > 1e10 ? expires : expires * 1000) - now) / 86400000,
  )
  const low = total > 0 && remaining / total < 0.1
  const expiring = days > 0 && days <= 3
  const remind =
    !lastError &&
    ((expiring && Number(userInfo?.remind_expire) === 1) ||
      (low && Number(userInfo?.remind_traffic) === 1))
  const plan =
    info?.plan?.name ??
    (accountState(info, servers.length) === 'no-plan'
      ? '未开通套餐'
      : '我的套餐')
  return (
    <XboardPanel sx={{ borderRadius: 3, p: '16px 20px' }}>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 1 }}>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="subtitle1" noWrap sx={{ fontWeight: 700 }}>
            {accountHydrated
              ? plan
              : lastError
                ? '账户信息暂不可用'
                : '正在同步账户…'}
          </Typography>
          <Typography noWrap variant="caption" color="text.secondary">
            {userInfo?.email ?? session?.email}{' '}
            {accountHydrated && ' · ' + servers.length + ' 个节点'}
          </Typography>
        </Box>
        {accountHydrated && (
          <Typography
            variant="body2"
            color={expiring ? 'warning.main' : 'text.secondary'}
          >
            {expires > 0
              ? formatDateTime(expires).slice(0, 10) + ' 到期'
              : info?.expired_at === null
                ? '不限期'
                : ''}
          </Typography>
        )}
        <Button
          size="small"
          endIcon={<ArrowForwardRounded />}
          onClick={() => navigate('/plans')}
        >
          查看套餐
        </Button>
      </Stack>
      {accountHydrated && total > 0 && (
        <>
          <LinearProgress
            variant="determinate"
            value={Math.min(100, (100 * used) / total)}
            color={low ? 'warning' : 'primary'}
            sx={{
              height: 6,
              borderRadius: 4,
              mb: 1,
              bgcolor: 'action.selected',
            }}
          />
          <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
            <Typography variant="caption" color="text.secondary">
              已用 {formatBytes(used)} / {formatBytes(total)}
            </Typography>
            <Typography variant="caption" sx={{ fontWeight: 700 }}>
              剩余 {formatBytes(remaining)}
            </Typography>
          </Stack>
        </>
      )}
      {remind && (
        <Typography variant="caption" color="warning.main">
          {expiring && Number(userInfo?.remind_expire) === 1
            ? '套餐将在 ' + days + ' 天内到期'
            : '本期剩余流量不足 10%'}
        </Typography>
      )}
    </XboardPanel>
  )
}

export function Dashboard() {
  const navigate = useNavigate()
  const {
    accountHydrated,
    profileReady,
    servers,
    subscribeInfo,
    refreshAccount,
    lastError,
    refreshing,
  } = useXboard()
  const { mode, group, pending } = useNodeGroups()
  const ai = useAiMode()
  const { clashConfig } = useClashConfigData()
  const { indicator, configState, invalidateProxyState, toggleSystemProxy } =
    useSystemProxyState()
  const { verge, patchVerge } = useVerge()
  const { refreshClashConfig } = useAppRefreshers()
  const [actionLabel, setActionLabel] = useState('')
  const busy = !!actionLabel
  const [settings, setSettings] = useState(false)
  const tun = !!clashConfig?.tun?.enable
  const active = indicator || tun
  const enabled = active || configState || !!verge?.enable_tun_mode
  const state = accountState(subscribeInfo, servers.length)
  const loading =
    !lastError && (!accountHydrated || pending || (!profileReady && refreshing))
  const modeName =
    mode === 'global' ? '全局模式' : mode === 'direct' ? '直连模式' : '规则模式'
  const blocked =
    state !== 'available' || !profileReady || (!group?.now && mode !== 'direct')
  const toggle = useLockFn(async () => {
    setActionLabel(enabled ? '正在断开…' : '正在连接…')
    try {
      if (enabled) {
        if (tun || verge?.enable_tun_mode)
          await patchVerge({
            enable_tun_mode: false,
            enable_system_proxy: false,
          })
        else await toggleSystemProxy(false)
      } else {
        if (mode === 'direct') {
          setSettings(true)
          return
        }
        if (blocked || pending || !ai.ready) return
        await enableIfFree(toggleSystemProxy)
      }
    } catch (error) {
      showNotice.error(
        error instanceof Error ? error.message : '操作未完成，请运行网络诊断',
      )
    } finally {
      await Promise.allSettled([
        invalidateProxyState(),
        refreshClashConfig(),
        queryClient.invalidateQueries({ queryKey: ['getVergeConfig'] }),
      ])
      setActionLabel('')
    }
  })
  const status = busy
    ? actionLabel
    : active
      ? mode === 'direct'
        ? '当前为直连模式'
        : '已连接'
      : enabled
        ? '等待代理生效'
        : loading
          ? '准备线路中…'
          : '未连接'
  const action = enabled
    ? '断开连接'
    : mode === 'direct'
      ? '切换模式'
      : '一键连接'
  const alert =
    lastError ||
    (accountHydrated && accountMessages[state]) ||
    (!pending && profileReady && !group?.now && mode !== 'direct'
      ? '未能读取当前线路，请尝试网络诊断或更新节点'
      : '')
  const link = !lastError && ['expired', 'exhausted', 'no-plan'].includes(state)
  return (
    <Stack
      sx={{
        height: '100%',
        boxSizing: 'border-box',
        overflowY: 'auto',
        bgcolor: 'var(--page-background-color)',
        p: '22px clamp(20px, 3vw, 40px) 26px',
      }}
      spacing={1.5}
    >
      <Stack
        direction="row"
        data-tauri-drag-region="true"
        sx={{ alignItems: 'center', justifyContent: 'space-between' }}
      >
        <Typography variant="h5" sx={{ fontWeight: 650 }}>
          连接首页
        </Typography>
        <Stack direction="row" spacing={1}>
          <NetworkDiagnostics />
          <Button
            variant="outlined"
            size="small"
            startIcon={<TuneRounded />}
            onClick={() => setSettings(true)}
          >
            {modeName}
          </Button>
        </Stack>
      </Stack>
      {alert && (
        <Alert
          severity="warning"
          action={
            <Button
              size="small"
              disabled={refreshing}
              onClick={() => {
                if (link) navigate('/plans')
                else void refreshAccount()
              }}
            >
              {link ? '查看套餐' : '重新同步'}
            </Button>
          }
        >
          {alert}
        </Alert>
      )}
      {!alert && ai.message && (
        <Alert
          severity="warning"
          action={
            <Button size="small" onClick={ai.retry}>
              重试
            </Button>
          }
        >
          {ai.message}
          {enabled ? '。当前连接保持不变' : ''}
        </Alert>
      )}
      <Box
        sx={{
          flex: 1,
          minHeight: 315,
          display: 'grid',
          placeItems: 'center',
          position: 'relative',
          isolation: 'isolate',
        }}
      >
        <Box
          component="svg"
          aria-hidden="true"
          viewBox="0 0 800 220"
          preserveAspectRatio="none"
          sx={{
            width: '100%',
            height: '58%',
            top: '35%',
            position: 'absolute',
            zIndex: -1,
            color: active ? 'success.main' : 'primary.main',
            opacity: 0.18,
          }}
        >
          {Array.from({ length: 14 }, (_, i) => (
            <path
              key={i}
              fill="none"
              stroke="currentColor"
              strokeWidth=".9"
              d={`M0 ${80 + i * 7} C160 ${5 + i * 4} 210 ${210 - i * 6} 400 107 S630 ${15 + i * 11} 800 ${125 - i * 4}`}
            />
          ))}
        </Box>
        <Stack sx={{ alignItems: 'center', gap: 1 }}>
          <Typography role="status" sx={{ fontSize: 24, fontWeight: 650 }}>
            {status}
          </Typography>
          <Typography
            variant="body2"
            sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
          >
            {active ? (
              <>
                <Elapsed /> · {tun ? '虚拟网卡' : '系统代理'}
              </>
            ) : enabled ? (
              '请检查系统设置或运行网络诊断'
            ) : blocked && !loading ? (
              '同步后即可使用'
            ) : loading ? (
              '加载完成后即可连接'
            ) : ai.enabled && mode !== 'direct' && !ai.ready ? (
              ai.message ? (
                'AI 模式暂不可用'
              ) : (
                '正在筛选 AI 节点…'
              )
            ) : group?.now ? (
              '点击下方按钮开始使用'
            ) : (
              '可在节点页查看线路'
            )}
          </Typography>
          <Stack sx={{ position: 'relative', alignItems: 'center' }}>
            <Button
              aria-label={action}
              disabled={
                busy ||
                (!enabled &&
                  (blocked ||
                    loading ||
                    !verge ||
                    (mode !== 'direct' && !ai.ready)))
              }
              onClick={() => void toggle()}
              sx={(theme) => {
                const color = active
                  ? '#087e60'
                  : theme.palette.mode === 'dark'
                    ? '#2c5860'
                    : '#193e42'
                return {
                  my: 4,
                  borderRadius: '50%',
                  height: 128,
                  width: 128,
                  minWidth: 128,
                  flexDirection: 'column',
                  gap: 0.8,
                  bgcolor: color,
                  color: 'white',
                  fontWeight: 600,
                  boxShadow:
                    '0 0 0 10px ' +
                    alpha(color, 0.1) +
                    ',0 0 0 22px ' +
                    alpha(color, 0.045) +
                    ',0 12px 32px ' +
                    alpha(color, 0.24),
                  backgroundImage:
                    'linear-gradient(145deg, ' +
                    alpha('#fff', 0.19) +
                    ',transparent 75%)',
                  transition: theme.transitions.create([
                    'background-color',
                    'transform',
                  ]),
                  '&:hover': { bgcolor: color, transform: 'scale(1.04)' },
                  '&:active': { transform: 'scale(.96)' },
                  '&.Mui-disabled': {
                    bgcolor: 'action.disabledBackground',
                    color: 'text.secondary',
                    boxShadow: 'none',
                  },
                }
              }}
            >
              <PowerSettingsNewRounded sx={{ fontSize: 46 }} />
              {action}
            </Button>
            <AiModeSwitch disabled={busy} />
          </Stack>
        </Stack>
      </Box>
      <Stack
        spacing={1.5}
        sx={{ width: '100%', maxWidth: 680, alignSelf: 'center' }}
      >
        <CurrentNodeSelector ready={profileReady} />
        <Usage />
      </Stack>
      <Dialog
        fullWidth
        maxWidth="xs"
        open={settings}
        onClose={() => setSettings(false)}
      >
        <DialogTitle>
          连接设置
          <IconButton
            aria-label="关闭"
            onClick={() => setSettings(false)}
            sx={{ float: 'right' }}
          >
            <CloseRounded />
          </IconButton>
        </DialogTitle>
        <DialogContent>
          <ClashModeCard />
          <ProxyTunCard />
        </DialogContent>
      </Dialog>
    </Stack>
  )
}
