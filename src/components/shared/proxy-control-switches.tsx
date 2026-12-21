import {
  BuildRounded,
  DeleteForeverRounded,
  PauseCircleOutlineRounded,
  PlayCircleOutlineRounded,
  SettingsRounded,
  WarningRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import type React from 'react'
import { Suspense, lazy, useRef, useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'

import { type DialogRef, Switch, TooltipIcon } from '@/components/base'
import { useServiceInstaller } from '@/hooks/use-service-installer'
import { useServiceUninstaller } from '@/hooks/use-service-uninstaller'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useSystemState } from '@/hooks/use-system-state'
import { useVerge } from '@/hooks/use-verge'
import { installService, restartCore } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import {
  prepareTun,
  tunAction,
  type TunAction,
  type TunStep,
} from '@/services/tun-setup'
import { isTauriRuntime } from '@/utils/tauri'

const SysproxyViewer = lazy(() =>
  import('@/components/setting/mods/sysproxy-viewer').then((module) => ({
    default: module.SysproxyViewer,
  })),
)
const TunViewer = lazy(() =>
  import('@/components/setting/mods/tun-viewer').then((module) => ({
    default: module.TunViewer,
  })),
)

interface ProxySwitchProps {
  label?: string
  mode?: 'system' | 'tun'
  onError?: (err: Error) => void
  noRightPadding?: boolean
}

interface SwitchRowProps {
  label: string
  active: boolean
  disabled?: boolean
  infoTitle: string
  onInfoClick?: () => void
  extraIcons?: React.ReactNode
  onToggle: (value: boolean) => Promise<void>
  onError?: (err: Error) => void
  highlight?: boolean
}

/**
 * 抽取的子组件：统一的开关 UI
 * active = 真实状态OS/配置 乐观更新
 */
const SwitchRow = ({
  label,
  active,
  disabled,
  infoTitle,
  onInfoClick,
  extraIcons,
  onToggle,
  onError,
  highlight,
}: SwitchRowProps) => {
  const theme = useTheme()
  const [pending, setPending] = useState(false)
  const handleChange = (_: React.ChangeEvent, value: boolean) => {
    setPending(true)
    onToggle(value)
      .catch((err) => onError?.(err))
      .finally(() => setPending(false))
  }

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 1,
        minWidth: 0,
        p: 1,
        pr: 2,
        borderRadius: 1,
        bgcolor: highlight
          ? alpha(theme.palette.success.main, 0.07)
          : 'transparent',
        opacity: disabled ? 0.6 : 1,
        transition: 'background-color 0.3s',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
        {active ? (
          <PlayCircleOutlineRounded
            sx={{ flex: '0 0 auto', color: 'success.main', mr: 1 }}
          />
        ) : (
          <PauseCircleOutlineRounded
            sx={{ flex: '0 0 auto', color: 'text.disabled', mr: 1 }}
          />
        )}
        <Typography
          variant="subtitle1"
          sx={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontWeight: 600,
            fontSize: '14px',
          }}
        >
          {label}
        </Typography>
        <TooltipIcon
          title={infoTitle}
          icon={SettingsRounded}
          onClick={onInfoClick}
          sx={{ ml: 1 }}
        />
        {extraIcons}
      </Box>

      <Switch
        edge="end"
        slotProps={{ input: { 'aria-label': label } }}
        disabled={disabled || pending}
        checked={active}
        onChange={handleChange}
        sx={{ flex: '0 0 auto' }}
      />
    </Box>
  )
}

const ProxyControlSwitches = ({
  label,
  mode,
  onError,
  noRightPadding = false,
}: ProxySwitchProps) => {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const { installServiceAndRestartCore } = useServiceInstaller()
  const { uninstallServiceAndRestartCore } = useServiceUninstaller()
  const { indicator: systemProxyIndicator, toggleSystemProxy } =
    useSystemProxyState()
  const { isServiceOk, isTunModeAvailable, mutateSystemState } =
    useSystemState()

  const sysproxyRef = useRef<DialogRef>(null)
  const tunRef = useRef<DialogRef>(null)
  const canOpenPlatformDialogs = isTauriRuntime()

  const { enable_tun_mode } = verge ?? {}

  const switchMode =
    mode ??
    (label === t('settings.sections.system.toggles.tunMode') ? 'tun' : 'system')
  const isSystemProxyMode = switchMode === 'system'
  const isTunMode = switchMode === 'tun'
  const navigate = useNavigate()
  const { state, pathname } = useLocation()
  const routedPrompt: TunAction | undefined =
    isTunMode &&
    (state?.tunSetup === 'install' || state?.tunSetup === 'restart')
      ? state.tunSetup
      : undefined
  const [localPrompt, setLocalPrompt] = useState<TunAction>()
  const prompt = localPrompt ?? routedPrompt
  const [phase, setPhase] = useState<TunStep>()
  const [failure, setFailure] = useState('')
  const setPrompt = (action?: TunAction) => {
    setLocalPrompt(action)
    setFailure('')
    if (!action && routedPrompt)
      navigate(pathname, { replace: true, state: null })
  }
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const check = async () => {
    const status = await mutateSystemState({
      cancelRefetch: true,
      throwOnError: true,
    })
    if (!status.data) throw new Error('无法读取服务状态')
    return status.data
  }
  const handleTunToggle = async (value: boolean) => {
    if (value) {
      const action = tunAction(await check())
      if (action !== 'ready') {
        setPrompt(action)
        return
      }
    }
    await patchVerge({ enable_tun_mode: value })
  }
  const confirmTun = useLockFn(async () => {
    if (!prompt) return
    let stage: TunStep = '检查服务'
    setFailure('')
    try {
      const outcome = await prepareTun(prompt, {
        progress: (step) => {
          stage = step
          setPhase(step)
        },
        check,
        install: installService,
        restart: restartCore,
        enable: async () => {
          if (!mountedRef.current) throw new Error('已离开设置')
          await patchVerge({ enable_tun_mode: true })
        },
      })
      if (outcome !== 'ready') {
        setPrompt(outcome)
        return
      }
      setPrompt(undefined)
      showNotice.success('虚拟网卡已开启')
    } catch {
      const help: Record<TunStep, string> = {
        检查服务: '暂时无法检查服务状态，请稍后重试。',
        等待系统授权: '安装未完成。请在系统弹窗中允许安装，或稍后再试。',
        切换网络服务: '网络服务还未就绪，虚拟网卡未开启。请稍后重试。',
        开启虚拟网卡: '服务已就绪，但未能开启虚拟网卡。请重试或运行网络诊断。',
      }
      setFailure(help[stage])
      void mutateSystemState()
    } finally {
      setPhase(undefined)
    }
  })
  const onInstallService = useLockFn(async () => {
    try {
      await installServiceAndRestartCore()
      await mutateSystemState()
    } catch (err) {
      showNotice.error(err)
    }
  })

  const onUninstallService = useLockFn(async () => {
    try {
      if (verge?.enable_tun_mode) {
        await handleTunToggle(false)
      }
      await uninstallServiceAndRestartCore()
      await mutateSystemState()
    } catch (err) {
      showNotice.error(err)
    }
  })

  return (
    <Box sx={{ width: '100%', pr: noRightPadding ? 1 : 2 }}>
      {isSystemProxyMode && (
        <SwitchRow
          label={
            label ?? t('settings.sections.proxyControl.fields.systemProxy')
          }
          active={systemProxyIndicator}
          infoTitle={t('settings.sections.proxyControl.tooltips.systemProxy')}
          onInfoClick={() =>
            canOpenPlatformDialogs
              ? sysproxyRef.current?.open()
              : showNotice.info('系统代理详细设置需要在桌面客户端中打开')
          }
          onToggle={(value) => toggleSystemProxy(value)}
          onError={onError}
          highlight={systemProxyIndicator}
        />
      )}

      {isTunMode && (
        <SwitchRow
          label={label ?? t('settings.sections.proxyControl.fields.tunMode')}
          active={enable_tun_mode || false}
          infoTitle={t('settings.sections.proxyControl.tooltips.tunMode')}
          onInfoClick={() =>
            canOpenPlatformDialogs
              ? tunRef.current?.open()
              : showNotice.info('TUN 详细设置需要在桌面客户端中打开')
          }
          onToggle={handleTunToggle}
          onError={onError}
          disabled={!!phase}
          highlight={enable_tun_mode || false}
          extraIcons={
            <>
              {!isTunModeAvailable && (
                <>
                  <TooltipIcon
                    title={t(
                      'settings.sections.proxyControl.tooltips.tunUnavailable',
                    )}
                    icon={WarningRounded}
                    sx={{ color: 'warning.main', ml: 1 }}
                  />
                  <TooltipIcon
                    title={t(
                      'settings.sections.proxyControl.actions.installService',
                    )}
                    icon={BuildRounded}
                    color="primary"
                    onClick={onInstallService}
                    sx={{ ml: 1 }}
                  />
                </>
              )}
              {isServiceOk && (
                <TooltipIcon
                  title={t(
                    'settings.sections.proxyControl.actions.uninstallService',
                  )}
                  icon={DeleteForeverRounded}
                  color="secondary"
                  onClick={onUninstallService}
                  sx={{ ml: 1 }}
                />
              )}
            </>
          }
        />
      )}

      <Dialog
        open={!!prompt}
        fullWidth
        maxWidth="xs"
        onClose={() => {
          if (!phase) setPrompt(undefined)
        }}
        aria-labelledby="tun-setup-title"
      >
        <DialogTitle id="tun-setup-title">
          {prompt === 'restart'
            ? '切换到系统服务？'
            : '安装虚拟网卡所需的服务？'}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={1.5}>
            <Typography variant="body2" sx={{ lineHeight: 1.85 }}>
              {prompt === 'restart'
                ? '系统服务已经安装。切换后会自动开启虚拟网卡，无需重复安装。'
                : '首次使用虚拟网卡需要安装 MuaCloud 系统服务。请在系统弹窗中允许安装，完成后会自动开启虚拟网卡。'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              切换时网络可能短暂中断。也可以稍后再试，继续使用系统代理。
            </Typography>
            {phase && (
              <Stack role="status" spacing={1}>
                <LinearProgress />
                <Typography variant="body2">{phase}…</Typography>
              </Stack>
            )}
            {failure && <Alert severity="warning">{failure}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button
            color="inherit"
            disabled={!!phase}
            onClick={() => setPrompt(undefined)}
          >
            稍后再说
          </Button>
          <Button
            variant="contained"
            disabled={!!phase}
            onClick={() => void confirmTun()}
          >
            {phase
              ? '处理中…'
              : failure
                ? '重试'
                : prompt === 'restart'
                  ? '切换并开启'
                  : '安装并开启'}
          </Button>
        </DialogActions>
      </Dialog>
      {canOpenPlatformDialogs && (
        <Suspense fallback={null}>
          <SysproxyViewer ref={sysproxyRef} />
          <TunViewer ref={tunRef} />
        </Suspense>
      )}
    </Box>
  )
}

export default ProxyControlSwitches
