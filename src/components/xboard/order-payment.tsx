import {
  ArrowForwardRounded,
  RefreshRounded,
  ScheduleRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Divider,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { XboardPanel } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { orderAmount, periodText, planName } from '@/services/xboard/format'
import {
  findPaymentById,
  getDefaultPaymentId,
  getPaymentId,
  getPaymentLabel,
  getTradeNo,
  getUsablePayments,
  orderStatus,
} from '@/services/xboard/order'
import type { XboardRecord } from '@/services/xboard/types'

export function OrderPaymentActions({ order }: { order: XboardRecord }) {
  const { payment, manageOrder, resourceCache } = useXboard()
  const [choice, setChoice] = useState('')
  const [confirming, setConfirming] = useState(false)
  const current = getTradeNo(order) === getTradeNo(payment.order)
  const processing = orderStatus(order) === '1'
  const busy = payment.busy
  const methods = getUsablePayments(resourceCache.payments ?? [])
  const preferred =
    (current && payment.method) ||
    getPaymentId(order.payment) ||
    String(order.payment_id ?? order.method ?? '')
  const method =
    [choice, preferred].find((value) => findPaymentById(methods, value)) ||
    getDefaultPaymentId(methods)
  const query = () => void manageOrder(order, 'check', method)

  if (confirming && !processing) {
    return (
      <Stack spacing={1.5}>
        <Alert severity="warning">
          确认取消这笔订单？取消后将无法继续支付。如果已付款，请保留订单并查询支付结果。
        </Alert>
        <Stack
          direction="row"
          spacing={1.25}
          sx={{ justifyContent: 'flex-end' }}
        >
          <Button
            color="inherit"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            保留订单
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={busy}
            onClick={() => {
              setConfirming(false)
              void manageOrder(order, 'cancel', method)
            }}
          >
            确认取消
          </Button>
        </Stack>
      </Stack>
    )
  }
  return (
    <Stack spacing={1.5}>
      {!processing && (
        <TextField
          label="支付方式"
          select
          size="small"
          value={method}
          disabled={busy || !methods.length}
          slotProps={{
            inputLabel: { shrink: true },
            select: {
              displayEmpty: true,
              renderValue: () =>
                methods.length
                  ? getPaymentLabel(findPaymentById(methods, method))
                  : '暂无可用支付方式',
            },
          }}
          onChange={(event) => setChoice(event.target.value)}
        >
          {methods.length ? (
            methods.map((item) => (
              <MenuItem key={getPaymentId(item)} value={getPaymentId(item)}>
                {getPaymentLabel(item)}
              </MenuItem>
            ))
          ) : (
            <MenuItem value="">暂无可用支付方式</MenuItem>
          )}
        </TextField>
      )}
      <Typography
        role="status"
        variant="body2"
        sx={{
          color:
            current && payment.severity === 'warning'
              ? 'warning.main'
              : 'text.secondary',
        }}
      >
        {(current && payment.message) ||
          (processing
            ? '套餐正在开通，请勿重复付款。'
            : '关闭支付页不会取消订单。如果已付款，请先查询支付结果。')}
      </Typography>
      <Stack
        direction="row"
        sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}
      >
        <Button
          disabled={busy}
          onClick={query}
          startIcon={
            busy && current && payment.action === 'check' ? (
              <CircularProgress size={15} />
            ) : (
              <RefreshRounded />
            )
          }
          sx={{ mr: 'auto' }}
        >
          查询支付结果
        </Button>
        {!processing && (
          <>
            <Button
              color="inherit"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              取消订单
            </Button>
            <Button
              variant="contained"
              disabled={busy || (!method && order.total_amount !== 0)}
              startIcon={
                busy && current && payment.action === 'pay' ? (
                  <CircularProgress size={15} color="inherit" />
                ) : undefined
              }
              onClick={() => void manageOrder(order, 'pay', method)}
            >
              继续支付
            </Button>
          </>
        )}
      </Stack>
    </Stack>
  )
}

export function PendingOrderPanel({ order }: { order: XboardRecord }) {
  const navigate = useNavigate()
  const panelRef = useRef<HTMLDivElement>(null)
  const processing = orderStatus(order) === '1'
  useEffect(() => {
    panelRef.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <Box ref={panelRef} sx={{ scrollMarginTop: 16 }}>
      <XboardPanel
        title={
          <Box
            component="span"
            sx={{ display: 'flex', alignItems: 'center', gap: 0.9 }}
          >
            <ScheduleRounded
              sx={{
                color: processing ? 'primary.main' : 'warning.main',
                fontSize: 19,
              }}
            />
            {processing ? '套餐开通中' : '待支付订单'}
          </Box>
        }
        action={
          <Button
            size="small"
            endIcon={<ArrowForwardRounded />}
            onClick={() =>
              navigate('/orders', { state: { showPayment: true } })
            }
          >
            订单详情
          </Button>
        }
      >
        <Stack spacing={2}>
          <Stack
            direction="row"
            sx={{
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1.5,
              flexWrap: 'wrap',
            }}
          >
            <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <Typography sx={{ fontSize: 16, fontWeight: 600 }}>
                {planName(order)}
                {periodText(order) && ' · ' + periodText(order)}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ userSelect: 'text' }}
              >
                订单号 {getTradeNo(order)}
              </Typography>
            </Box>
            <Typography
              sx={{
                fontSize: 24,
                fontWeight: 650,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <Typography
                component="span"
                variant="caption"
                color="text.secondary"
                sx={{ mr: 1 }}
              >
                {processing ? '订单金额' : '待付金额'}
              </Typography>
              {orderAmount(order)}
            </Typography>
          </Stack>
          <Divider />
          <OrderPaymentActions order={order} />
        </Stack>
      </XboardPanel>
    </Box>
  )
}
