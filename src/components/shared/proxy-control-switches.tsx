import {
  BuildRounded,
  DeleteForeverRounded,
  PauseCircleOutlineRounded,
  PlayCircleOutlineRounded,
  SettingsRounded,
  WarningRounded,
} from '@mui/icons-material'
import { Box, Typography, alpha, useTheme } from '@mui/material'
import { useLockFn } from 'ahooks'
import type React from 'react'
import { Suspense, lazy, useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { type DialogRef, Switch, TooltipIcon } from '@/components/base'
import { useServiceInstaller } from '@/hooks/use-service-installer'
import { useServiceUninstaller } from '@/hooks/use-service-uninstaller'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useSystemState } from '@/hooks/use-system-state'
import { useVerge } from '@/hooks/use-verge'
import { showNotice } from '@/services/notice-service'
import { proxyTogglePatch } from '@/services/proxy-mode'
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
  mode?: 'system' | 'tun' | 'both'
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
 * 等待原生配置提交完成后再切换，避免切换过程中两个开关都显示为开启。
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
  const handleChange = (_: React.ChangeEvent, value: boolean) => {
    onToggle(value).catch((error) => {
      if (onError) onError(error)
      else showNotice.error(error)
    })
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
        {active && highlight ? (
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
        disabled={disabled}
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
  const { verge, mutateVerge, patchVerge } = useVerge()
  const { installServiceAndRestartCore } = useServiceInstaller()
  const { uninstallServiceAndRestartCore } = useServiceUninstaller()
  const {
    indicator: systemProxyIndicator,
    toggleSystemProxy,
    invalidateProxyState,
  } = useSystemProxyState()
  const { isServiceOk, isTunModeAvailable, mutateSystemState } =
    useSystemState()

  const sysproxyRef = useRef<DialogRef>(null)
  const tunRef = useRef<DialogRef>(null)
  const canOpenPlatformDialogs = isTauriRuntime()

  const { enable_tun_mode } = verge ?? {}

  const showErrorNotice = useCallback(
    (msg: string) => showNotice.error(msg),
    [],
  )

  const [switching, setSwitching] = useState(false)
  const changeProxy = useLockFn(async (change: () => Promise<void>) => {
    setSwitching(true)
    try {
      await change()
    } finally {
      setSwitching(false)
    }
  })

  const handleTunToggle = async (value: boolean) => {
    if (value && !isTunModeAvailable) {
      const msgKey = 'settings.sections.proxyControl.tooltips.tunUnavailable'
      showErrorNotice(msgKey)
      throw new Error(t(msgKey))
    }
    const systemActive =
      systemProxyIndicator || Boolean(verge?.enable_system_proxy)
    try {
      await patchVerge(proxyTogglePatch('tun', value, systemActive))
    } catch (error) {
      mutateVerge()
      throw error
    } finally {
      if (value && systemActive) await invalidateProxyState()
    }
  }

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

  const switchMode =
    mode ??
    (label === t('settings.sections.system.toggles.tunMode') ? 'tun' : 'system')
  const systemActive =
    systemProxyIndicator && !(isTunModeAvailable && enable_tun_mode)
  // During service startup or a failed auto-disable, the stored TUN switch
  // must remain switchable off without advertising a working connection.
  const tunChecked = Boolean(enable_tun_mode) && !systemActive
  const isSystemProxyMode = switchMode !== 'tun'
  const isTunMode = switchMode !== 'system'

  return (
    <Box sx={{ width: '100%', pr: noRightPadding ? 1 : 2 }}>
      {isSystemProxyMode && (
        <SwitchRow
          label={
            label ?? t('settings.sections.proxyControl.fields.systemProxy')
          }
          active={systemActive}
          infoTitle={t('settings.sections.proxyControl.tooltips.systemProxy')}
          onInfoClick={() =>
            canOpenPlatformDialogs
              ? sysproxyRef.current?.open()
              : showNotice.info('系统代理详细设置需要在桌面客户端中打开')
          }
          disabled={switching}
          onToggle={(value) => changeProxy(() => toggleSystemProxy(value))}
          onError={onError}
          highlight={systemActive}
        />
      )}

      {isTunMode && (
        <SwitchRow
          label={label ?? t('settings.sections.proxyControl.fields.tunMode')}
          active={tunChecked}
          infoTitle={t('settings.sections.proxyControl.tooltips.tunMode')}
          onInfoClick={() =>
            canOpenPlatformDialogs
              ? tunRef.current?.open()
              : showNotice.info('TUN 详细设置需要在桌面客户端中打开')
          }
          onToggle={(value) => changeProxy(() => handleTunToggle(value))}
          onError={onError}
          disabled={switching || (!isTunModeAvailable && !tunChecked)}
          highlight={isTunModeAvailable && Boolean(enable_tun_mode)}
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
