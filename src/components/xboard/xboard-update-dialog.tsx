import { SystemUpdateAltRounded } from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  Typography,
} from '@mui/material'
import { useMemoizedFn } from 'ahooks'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useVerge } from '@/hooks/use-verge'
import { useXboard } from '@/providers/xboard-context'
import { exitApp, openWebUrl } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { checkDesktopUpdate, installDesktopUpdate } from '@/services/update'
import { formatBytes } from '@/services/xboard/format'
import {
  type DesktopRelease,
  type UpdateOffer,
  type UpdateProgress,
  XBOARD_CHECK_UPDATE_EVENT,
  resolveClientUpdate,
  resolveUpdateOffer,
} from '@/services/xboard/update'
import getSystem from '@/utils/get-system'
import { isTauriRuntime } from '@/utils/tauri'
import { version as currentVersion } from '@root/package.json'

const SKIP_KEY = 'muacloud.client-update.skipped.v1'
const DAY = 24 * 60 * 60 * 1000
const getSkippedVersion = () => {
  try {
    return localStorage.getItem(SKIP_KEY)
  } catch {
    return null
  }
}
const errorText = (error: unknown, fallback: string) =>
  (error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : ''
  ).trim() || fallback

interface CheckResult {
  release: DesktopRelease | null
  error: string
  manual: boolean
}

const Progress = ({ value }: { value: UpdateProgress }) => {
  const { stage, downloaded, total } = value
  const downloading = stage === 'downloading'
  const percent =
    downloading && total && total > 0
      ? Math.min(100, Math.floor((downloaded * 100) / total))
      : null
  const label = downloading
    ? '正在下载更新'
    : stage === 'verifying'
      ? '正在验证安装包签名'
      : '正在安装，即将重新启动'
  return (
    <Stack spacing={1.25} role="status">
      <Stack
        direction="row"
        sx={{ alignItems: 'center', justifyContent: 'space-between' }}
      >
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {label}
        </Typography>
        {percent !== null && (
          <Typography variant="body2">{percent}%</Typography>
        )}
      </Stack>
      <LinearProgress
        aria-label={label}
        variant={percent === null ? 'indeterminate' : 'determinate'}
        value={percent ?? undefined}
        sx={{ height: 7, borderRadius: 4 }}
      />
      {downloading && (
        <Typography variant="caption" color="text.secondary">
          {formatBytes(downloaded)}
          {total ? ' / ' + formatBytes(total) : ''}
        </Typography>
      )}
    </Stack>
  )
}

export const XboardUpdateDialog = () => {
  const { remote, refreshRemoteConfig } = useXboard()
  const { verge } = useVerge()
  const auto = Boolean(verge) && verge?.auto_check_update !== false
  const [dismissed, setDismissed] = useState(getSkippedVersion)
  const [result, setResult] = useState<CheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [installError, setInstallError] = useState('')
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const pendingRef = useRef<{ manual: boolean } | null>(null)
  const installingRef = useRef<UpdateOffer | null>(null)
  const desktop = isTauriRuntime()
  const legacy = useMemo(
    () => resolveClientUpdate(remote.remoteConfig, currentVersion, getSystem()),
    [remote.remoteConfig],
  )
  const force = Boolean(legacy?.forceUpdate)
  const update = resolveUpdateOffer(
    result?.release ?? null,
    legacy,
    currentVersion,
  )

  const check = useMemoizedFn(async (manual: boolean, refresh: boolean) => {
    if (installingRef.current) return
    if (pendingRef.current) {
      if (manual) pendingRef.current.manual = true
      return
    }
    const request = { manual }
    pendingRef.current = request
    setChecking(true)
    if (manual) showNotice.info('正在检查更新…', 1500)
    let error = ''
    let release: DesktopRelease | null = null
    let remoteUpdate = legacy
    try {
      // Startup already refreshes XBoard in the provider. Other checks can
      // refresh it in parallel without gating the native updater on a slow mirror.
      const config = refresh
        ? refreshRemoteConfig(true)
            .then((next) => next?.remoteConfig)
            .catch(() => undefined)
        : null
      if (desktop) {
        try {
          release = await checkDesktopUpdate()
        } catch (err) {
          error = errorText(err, '检查更新失败，请稍后重试。')
        }
      }
      if (config) {
        let timeout: number | undefined
        const fresh = await Promise.race([
          config,
          new Promise<undefined>((resolve) => {
            timeout = window.setTimeout(() => resolve(undefined), 2500)
          }),
        ])
        window.clearTimeout(timeout)
        if (fresh)
          remoteUpdate = resolveClientUpdate(fresh, currentVersion, getSystem())
        else if (!desktop) error = '暂时无法获取更新信息，请稍后重试。'
      }
      const found = resolveUpdateOffer(release, remoteUpdate, currentVersion)
      if (request.manual) {
        setDismissed(null)
        setInstallError('')
        if (!error && !found) showNotice.success('已是最新版本')
      }
      setResult({ release, error, manual: request.manual })
    } finally {
      pendingRef.current = null
      setChecking(false)
    }
  })

  // Only one timer and event listener exist, regardless of how many settings
  // panels are mounted. Explicit manual and required updates ignore auto opt-out.
  useEffect(() => {
    const onCheck = () => void check(true, true)
    window.addEventListener(XBOARD_CHECK_UPDATE_EVENT, onCheck)
    return () => window.removeEventListener(XBOARD_CHECK_UPDATE_EVENT, onCheck)
  }, [check])
  const enabled = (desktop && auto) || force
  useEffect(() => {
    if (!enabled) return
    const startup = window.setTimeout(() => void check(false, false), 0)
    const daily = window.setInterval(() => void check(false, true), DAY)
    return () => {
      window.clearTimeout(startup)
      window.clearInterval(daily)
    }
  }, [enabled, check])

  const install = async () => {
    if (!update?.canInstall || installingRef.current || pendingRef.current)
      return
    installingRef.current = update
    setInstallError('')
    setProgress({ stage: 'downloading', downloaded: 0, total: null })
    try {
      await installDesktopUpdate(update.version, (next) => {
        if (installingRef.current === update) setProgress(next)
      })
      // The native command owns shutdown and relaunch on both platforms.
      setProgress({ stage: 'installing', downloaded: 0, total: null })
    } catch (err) {
      installingRef.current = null
      setProgress(null)
      setInstallError(errorText(err, '更新未完成，请稍后重试。'))
    }
  }

  const checkError = result?.error ?? ''
  const manualError = Boolean(result?.manual && checkError)
  const visible =
    force ||
    manualError ||
    Boolean(
      update &&
        result &&
        (result.manual || (auto && !checkError)) &&
        dismissed !== update.version,
    )
  if (!visible && !progress) return null

  const dismiss = (skip = false) => {
    if (force || progress) return
    if (skip && update) {
      try {
        localStorage.setItem(SKIP_KEY, update.version)
      } catch {
        showNotice.error('未能保存跳过设置。')
      }
    }
    setDismissed(update?.version ?? null)
    setResult(null)
    setInstallError('')
  }
  const exiting = () =>
    void exitApp().catch(() => showNotice.error('退出失败，请重试。'))
  const openDownload = async (url: string) => {
    if ((await openWebUrl(url)) && !force) dismiss()
  }
  const canInstall = Boolean(update?.canInstall)
  const awaitingCheck = force && desktop && !result
  const stale = installError.includes('重新检查')
  const retryCheck = Boolean(
    checkError ||
      stale ||
      (!canInstall && (force || !update?.downloads.length)),
  )
  return (
    <Dialog
      open
      maxWidth="xs"
      fullWidth
      onClose={force || progress ? undefined : () => dismiss()}
    >
      <DialogTitle
        sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pb: 1 }}
      >
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            bgcolor: 'action.hover',
            color: 'primary.main',
            width: 40,
            height: 40,
            borderRadius: '12px',
            flexShrink: 0,
          }}
        >
          <SystemUpdateAltRounded />
        </Box>
        <Box>
          <Typography
            component="div"
            sx={{ fontWeight: 700, fontSize: 18, overflowWrap: 'anywhere' }}
          >
            {update ? '发现新版本 v' + update.version : '检查更新失败'}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            当前版本 v{currentVersion}
          </Typography>
        </Box>
      </DialogTitle>
      <DialogContent sx={{ pt: '12px !important' }}>
        <Stack spacing={1.5}>
          {progress ? (
            <Progress value={progress} />
          ) : (
            <>
              {force && <Alert severity="warning">请更新后再继续使用。</Alert>}
              {update?.notes && (
                <Typography
                  variant="body2"
                  sx={{
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    lineHeight: 1.7,
                  }}
                >
                  {update.notes}
                </Typography>
              )}
              {(installError || checkError) && (
                <Alert severity="error" sx={{ overflowWrap: 'anywhere' }}>
                  {installError || checkError}
                </Alert>
              )}
              {update && canInstall && (
                <Typography color="text.secondary" variant="body2">
                  确认后将下载并验证安装包。安装时会暂时断开连接，完成后自动重启应用。
                </Typography>
              )}
              {awaitingCheck && <LinearProgress aria-label="正在检查更新" />}
              {update && !canInstall && !awaitingCheck && (
                <Stack spacing={1}>
                  <Typography color="text.secondary" variant="body2">
                    {update.portable ? '便携版需要手动更新。' : ''}
                    {update.downloads.length
                      ? '请在浏览器中下载安装包，下载后手动安装。'
                      : '暂时没有可用的安装包，请稍后重试。'}
                  </Typography>
                  {update.downloads.map(({ url, label }) => (
                    <Button
                      key={url}
                      variant="outlined"
                      onClick={() => void openDownload(url)}
                    >
                      {label === '手动下载' ? label : '手动下载 · ' + label}
                    </Button>
                  ))}
                </Stack>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      {!progress && (
        <DialogActions
          sx={{ px: 3, pb: 2.5, pt: 0, gap: 0.5, flexWrap: 'wrap' }}
        >
          {force ? (
            <Button color="inherit" onClick={exiting}>
              退出应用
            </Button>
          ) : (
            <>
              {update && (
                <Button color="inherit" onClick={() => dismiss(true)}>
                  跳过此版本
                </Button>
              )}
              <Button color="inherit" onClick={() => dismiss()}>
                {update ? '稍后' : '关闭'}
              </Button>
            </>
          )}
          {installError && !stale && (
            <Button disabled={checking} onClick={() => void check(true, true)}>
              重新检查
            </Button>
          )}
          {(canInstall || retryCheck) && (
            <Button
              variant="contained"
              disabled={checking || awaitingCheck}
              startIcon={
                checking ? (
                  <CircularProgress size={16} color="inherit" />
                ) : undefined
              }
              onClick={() =>
                canInstall && !stale ? void install() : void check(true, true)
              }
            >
              {checking || awaitingCheck
                ? '正在检查'
                : stale || (retryCheck && force && !checkError)
                  ? '重新检查'
                  : installError || retryCheck
                    ? '重试'
                    : '立即更新'}
            </Button>
          )}
        </DialogActions>
      )}
    </Dialog>
  )
}
