import {
  DataUsageRounded,
  DownloadRounded,
  RefreshRounded,
  UploadRounded,
} from '@mui/icons-material'
import {
  Alert,
  alpha,
  Box,
  Button,
  CircularProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useMemo, useState } from 'react'

import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty, XboardPanel } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { formatBytes, formatDateTime } from '@/services/xboard/format'

const TrafficRecordsPage = () => {
  const { session, appConfig, resourceCache, loadTrafficLogs } = useXboard()
  const [failed, setFailed] = useState(false)
  const [refreshingLogs, setRefreshingLogs] = useState(false)

  const featureEnabled = ![false, 0, '0', 'false'].includes(
    appConfig?.features?.enable_traffic_log,
  )
  useEffect(() => {
    // A cache hit after a failed manual refresh is not a successful reload.
    if (!session || !featureEnabled || resourceCache.trafficLogs) return
    void loadTrafficLogs().then(
      () => setFailed(false),
      () => setFailed(true),
    )
  }, [session, loadTrafficLogs, resourceCache.trafficLogs, featureEnabled])

  const refreshLogs = useLockFn(async () => {
    setRefreshingLogs(true)
    try {
      await loadTrafficLogs(true)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setRefreshingLogs(false)
    }
  })

  const trafficLogs = useMemo(
    () => resourceCache.trafficLogs ?? [],
    [resourceCache.trafficLogs],
  )
  const summary = useMemo(
    () =>
      trafficLogs.reduce(
        (acc, item) => {
          const upload = Number(item.u ?? 0)
          const download = Number(item.d ?? 0)
          acc.upload += Number.isFinite(upload) ? upload : 0
          acc.download += Number.isFinite(download) ? download : 0
          return acc
        },
        { upload: 0, download: 0 },
      ),
    [trafficLogs],
  )

  if (!session) {
    return (
      <XboardPage title="流量记录">
        <XboardEmpty title="请先登录" description="登录后才能查看流量记录。" />
      </XboardPage>
    )
  }

  if (!featureEnabled) {
    return (
      <XboardPage title="流量记录">
        <XboardEmpty title="暂未开放流量记录" />
      </XboardPage>
    )
  }

  const totals = [
    {
      label: '流量合计',
      value: summary.upload + summary.download,
      icon: DataUsageRounded,
      color: 'primary',
    },
    {
      label: '上传',
      value: summary.upload,
      icon: UploadRounded,
      color: 'secondary',
    },
    {
      label: '下载',
      value: summary.download,
      icon: DownloadRounded,
      color: 'primary',
    },
  ] as const

  return (
    <XboardPage
      title="流量记录"
      action={
        <Button
          variant="outlined"
          startIcon={
            refreshingLogs ? (
              <CircularProgress color="inherit" size={16} />
            ) : (
              <RefreshRounded />
            )
          }
          disabled={refreshingLogs}
          onClick={() => void refreshLogs()}
        >
          刷新
        </Button>
      }
    >
      {failed && (
        <Alert severity="error" sx={{ mb: 2 }}>
          流量记录加载失败，请点击刷新重试。
          {resourceCache.trafficLogs && '显示的是上次加载的内容。'}
        </Alert>
      )}
      {!resourceCache.trafficLogs ? (
        !failed && <CircularProgress size={24} aria-label="正在加载流量记录" />
      ) : trafficLogs.length ? (
        <Stack spacing={2}>
          <XboardPanel sx={{ px: 0 }}>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              }}
            >
              {totals.map(({ label, value, icon: Icon, color }) => (
                <Stack
                  key={label}
                  spacing={0.9}
                  sx={{
                    px: 'clamp(14px, 2.5vw, 32px)',
                    '& + &': {
                      borderLeft: '1px solid var(--panel-border-color)',
                    },
                  }}
                >
                  <Stack
                    direction="row"
                    spacing={0.8}
                    sx={{ alignItems: 'center' }}
                  >
                    <Box
                      sx={(theme) => ({
                        bgcolor: alpha(theme.palette[color].main, 0.1),
                        color: theme.palette[color].main,
                        borderRadius: '8px',
                        display: 'grid',
                        placeItems: 'center',
                        width: 26,
                        height: 26,
                      })}
                    >
                      <Icon sx={{ fontSize: 18 }} />
                    </Box>
                    <Typography variant="body2" color="text.secondary">
                      {label}
                    </Typography>
                  </Stack>
                  <Typography
                    sx={{
                      fontVariantNumeric: 'tabular-nums',
                      fontWeight: 700,
                      fontSize: 'clamp(20px, 2.55vw, 28px)',
                      letterSpacing: '-0.4px',
                      lineHeight: 1.3,
                    }}
                  >
                    {formatBytes(value)}
                  </Typography>
                </Stack>
              ))}
            </Box>
          </XboardPanel>
          <XboardPanel
            title="用量明细"
            action={
              <Typography variant="body2" color="text.secondary">
                共 {trafficLogs.length} 条记录
              </Typography>
            }
            sx={{ pb: 0.5 }}
          >
            <TableContainer sx={{ borderRadius: '10px' }}>
              <Table
                aria-label="流量明细"
                size="small"
                sx={{
                  '& .MuiTableCell-root': {
                    px: 'clamp(8px, 1.4vw, 18px)',
                    whiteSpace: 'nowrap',
                    fontSize: 13,
                  },
                  '& tbody tr:last-of-type td': { borderBottom: 0 },
                }}
              >
                <TableHead>
                  <TableRow>
                    <TableCell>时间</TableCell>
                    <TableCell align="right">上传</TableCell>
                    <TableCell align="right">下载</TableCell>
                    <TableCell align="right">合计</TableCell>
                    <TableCell align="right">倍率</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {trafficLogs.map((item) => {
                    const upload = Number(item.u ?? 0)
                    const download = Number(item.d ?? 0)
                    const total =
                      (Number.isFinite(upload) ? upload : 0) +
                      (Number.isFinite(download) ? download : 0)

                    return (
                      <TableRow
                        hover
                        key={`${item.record_at ?? 'record'}-${item.u ?? 0}-${item.d ?? 0}-${item.server_rate ?? 1}`}
                      >
                        <TableCell>
                          {item.record_at
                            ? formatDateTime(item.record_at)
                            : '—'}
                        </TableCell>
                        <TableCell
                          align="right"
                          sx={{ color: 'text.secondary' }}
                        >
                          {formatBytes(upload)}
                        </TableCell>
                        <TableCell
                          align="right"
                          sx={{ color: 'text.secondary' }}
                        >
                          {formatBytes(download)}
                        </TableCell>
                        <TableCell align="right" sx={{ fontWeight: 700 }}>
                          {formatBytes(total)}
                        </TableCell>
                        <TableCell align="right">
                          <Box
                            component="span"
                            sx={{
                              bgcolor: 'action.hover',
                              borderRadius: '6px',
                              px: 0.9,
                              py: 0.35,
                              fontSize: 12,
                            }}
                          >
                            {item.server_rate ?? 1}×
                          </Box>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          </XboardPanel>
        </Stack>
      ) : (
        <XboardEmpty
          title="暂无流量记录"
          description="有流量记录后，就能在这里查看上传和下载用量。"
        />
      )}
    </XboardPage>
  )
}

export default TrafficRecordsPage
