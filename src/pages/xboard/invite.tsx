import { ContentCopyRounded, ReceiptLongRounded } from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Pagination,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useLockFn } from 'ahooks'
import { QRCodeSVG } from 'qrcode.react'
import { useState } from 'react'

import { useXboard } from '@/providers/xboard-context'
import { formatCurrency, formatDateTime } from '@/services/xboard/format'
import { buildInviteLink, getInviteCode } from '@/services/xboard/invite'
import type { XboardRecord } from '@/services/xboard/types'
import { isTauriRuntime } from '@/utils/tauri'

export const InviteShare = ({
  codes,
  refresh,
}: {
  codes: unknown
  refresh: () => Promise<unknown>
}) => {
  const { client, session, remote } = useXboard()
  const [creating, setCreating] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const code = getInviteCode(codes)
  const link = buildInviteLink(remote, code)

  const create = useLockFn(async () => {
    if (!session || code) return
    setCreating(true)
    setError('')
    try {
      await client.createInvite(session.authData)
    } catch (err) {
      setError(err instanceof Error ? err.message : '邀请码生成失败')
    } finally {
      // A timed-out request may still have used one of the limited slots.
      await refresh()
      setCreating(false)
    }
  })

  const copy = async (value: string, label: string) => {
    setFeedback('')
    setError('')
    try {
      if (isTauriRuntime()) await writeText(value)
      else await navigator.clipboard.writeText(value)
      setFeedback(label + '已复制')
    } catch {
      setError('复制失败，请选中文字手动复制。')
    }
  }

  if (!Array.isArray(codes))
    return <Alert severity="info">暂时无法获取邀请码，请刷新账户。</Alert>
  return (
    <Stack spacing={1.5}>
      <Divider />
      {code ? (
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={2}
          sx={{ alignItems: 'center' }}
        >
          {link && (
            <Box sx={{ bgcolor: '#fff', borderRadius: 1, lineHeight: 0 }}>
              <QRCodeSVG
                value={link}
                size={128}
                marginSize={4}
                level="M"
                title="扫码注册"
              />
            </Box>
          )}
          <Stack spacing={1} sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="body2" color="text.secondary">
              我的邀请码
            </Typography>
            <Typography
              sx={{
                fontSize: 22,
                fontWeight: 800,
                letterSpacing: 1.5,
                overflowWrap: 'anywhere',
                userSelect: 'text',
              }}
            >
              {code}
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ overflowWrap: 'anywhere', userSelect: 'text' }}
            >
              {link || '暂时无法生成邀请链接，可分享邀请码。'}
            </Typography>
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              sx={{ flexWrap: 'wrap' }}
            >
              {link && (
                <Button
                  variant="contained"
                  disableElevation
                  startIcon={<ContentCopyRounded />}
                  onClick={() => void copy(link, '邀请链接')}
                >
                  复制邀请链接
                </Button>
              )}
              <Button
                variant="outlined"
                onClick={() => void copy(code, '邀请码')}
              >
                复制邀请码
              </Button>
            </Stack>
          </Stack>
        </Stack>
      ) : (
        <Stack
          direction="row"
          spacing={2}
          sx={{ alignItems: 'center', justifyContent: 'space-between' }}
        >
          <Typography color="text.secondary" variant="body2">
            生成邀请码后，可分享注册链接和二维码。
          </Typography>
          <Button
            disabled={creating}
            variant="outlined"
            onClick={() => void create()}
          >
            {creating ? '生成中…' : '生成邀请码'}
          </Button>
        </Stack>
      )}
      {error && (
        <Alert severity="error" onClose={() => setError('')}>
          {error}
        </Alert>
      )}
      {feedback && (
        <Alert severity="success" onClose={() => setFeedback('')}>
          {feedback}
        </Alert>
      )}
    </Stack>
  )
}

const pageSize = 10
export const CommissionHistory = ({ currency }: { currency: string }) => {
  const { client, session } = useXboard()
  const [page, setPage] = useState(0)
  const history = useQuery({
    queryKey: ['commission-history', session?.loggedInAt, page],
    enabled: page > 0 && Boolean(session),
    queryFn: () => client.inviteDetails(session!.authData, page, pageSize),
    retry: false,
    gcTime: 0,
  })
  const rows: XboardRecord[] = history.data?.data ?? []
  const pages = Math.ceil(Number(history.data?.total ?? 0) / pageSize)
  return (
    <>
      <Button
        size="small"
        startIcon={<ReceiptLongRounded />}
        onClick={() => setPage(1)}
      >
        返利明细
      </Button>
      <Dialog
        open={page > 0}
        onClose={() => setPage(0)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>返利明细</DialogTitle>
        <DialogContent dividers>
          {history.isPending ? (
            <CircularProgress aria-label="正在加载返利明细" size={22} />
          ) : history.isError ? (
            <Alert
              severity="error"
              action={
                <Button onClick={() => void history.refetch()}>重试</Button>
              }
            >
              无法加载返利明细
            </Alert>
          ) : rows.length ? (
            <TableContainer>
              <Table size="small" aria-label="已入账返利">
                <TableHead>
                  <TableRow>
                    <TableCell>时间</TableCell>
                    <TableCell align="right">订单金额</TableCell>
                    <TableCell align="right">返利金额</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id ?? row.trade_no}>
                      <TableCell>
                        {row.created_at ? formatDateTime(row.created_at) : '—'}
                      </TableCell>
                      <TableCell align="right">
                        {formatCurrency(row.order_amount, currency)}
                      </TableCell>
                      <TableCell
                        align="right"
                        sx={{ fontWeight: 700, color: 'success.main' }}
                      >
                        {formatCurrency(row.get_amount, currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          ) : (
            <Typography color="text.secondary">暂无已入账返利</Typography>
          )}
        </DialogContent>
        <DialogActions>
          {pages > 1 && (
            <Pagination
              count={pages}
              page={page}
              onChange={(_, next) => setPage(next)}
              size="small"
            />
          )}
          <Button onClick={() => setPage(0)}>关闭</Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
