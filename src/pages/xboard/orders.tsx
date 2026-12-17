import {
  CheckRounded,
  ExpandMoreRounded,
  ScheduleRounded,
  ReceiptLongRounded,
} from '@mui/icons-material'
import {
  Alert,
  alpha,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  Typography,
} from '@mui/material'
import { useLockFn, useMount } from 'ahooks'
import { useMemo, useState } from 'react'

import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty, XboardPanel } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import {
  formatCurrency,
  formatDateTime,
  orderStatusText,
} from '@/services/xboard/format'
import { orderAmount, getTradeNo } from '@/services/xboard/order'
import type { XboardRecord } from '@/services/xboard/types'

import { CheckoutNotice, PaymentChoice, RefreshButton } from './commerce'
import { useOrderCheckout } from './use-order-checkout'
import { periodLabel, usePaymentChoice } from './use-payment-choice'

const getOrderStatus = (order: XboardRecord) =>
  String(order.status ?? order.order_status ?? '').toLowerCase()

const isPendingOrderStatus = (status: string) =>
  status === '0' || status === 'pending' || status === 'unpaid'

const isPaidOrderStatus = (status: string) =>
  status === '3' ||
  status === 'paid' ||
  status === 'success' ||
  status === 'completed'

const isZeroAmount = (order: XboardRecord) =>
  orderAmount(order.total_amount) === 0

const isPayableOrder = (order: XboardRecord) => {
  return isPendingOrderStatus(getOrderStatus(order))
}

const isVisibleOrder = (order: XboardRecord) => {
  const status = getOrderStatus(order)
  return (
    isPendingOrderStatus(status) ||
    isPaidOrderStatus(status) ||
    status === '1' ||
    status === 'processing'
  )
}

const orderNumber = (order: XboardRecord) =>
  getTradeNo(order) || String(order.id ?? '')
const orderName = (order: XboardRecord) =>
  String(order.plan?.name || order.plan_name || '套餐订单')

const OrderSummary = ({
  order,
  currency,
}: {
  order: XboardRecord
  currency: string
}) => {
  const [expanded, setExpanded] = useState(false)
  const status = getOrderStatus(order)
  const pending = isPayableOrder(order)
  const paid = isPaidOrderStatus(status)
  const tone = pending ? 'warning' : paid ? 'primary' : 'info'
  const Icon = pending
    ? ReceiptLongRounded
    : paid
      ? CheckRounded
      : ScheduleRounded
  const createdAt = order.created_at ?? order.createdAt
  const period = periodLabel(order.period)
  const money = (amount: unknown) =>
    formatCurrency(amount, order.currency ?? order.plan?.currency ?? currency)
  const details = [
    ['订单号', orderNumber(order) || '暂无'],
    ['支付时间', Number(order.paid_at) > 0 && formatDateTime(order.paid_at)],
    ['支付方式', order.payment?.name],
    [
      '优惠金额',
      Number(order.discount_amount) > 0 && money(order.discount_amount),
    ],
    [
      '套餐折抵',
      Number(order.surplus_amount) > 0 && money(order.surplus_amount),
    ],
    [
      '余额抵扣',
      Number(order.balance_amount) > 0 && money(order.balance_amount),
    ],
    ['返还余额', Number(order.refund_amount) > 0 && money(order.refund_amount)],
  ]
  return (
    <Box>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
        <Box
          sx={(theme) => ({
            color:
              theme.palette[tone][
                theme.palette.mode === 'dark' ? 'light' : 'dark'
              ],
            bgcolor: alpha(theme.palette[tone].main, 0.1),
            borderRadius: '12px',
            width: 40,
            height: 40,
            flexShrink: 0,
            display: 'grid',
            placeItems: 'center',
          })}
        >
          <Icon sx={{ fontSize: 21 }} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography
            sx={{ overflowWrap: 'anywhere', fontWeight: 700, fontSize: 15 }}
          >
            {orderName(order)}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {[period, Number(createdAt) > 0 && formatDateTime(createdAt)]
              .filter(Boolean)
              .join(' · ')}
          </Typography>
        </Box>
        <Box sx={{ textAlign: 'right' }}>
          <Typography
            sx={{
              fontWeight: 700,
              fontSize: 16,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {money(order.total_amount ?? order.amount ?? order.price)}
          </Typography>
          <Typography
            variant="caption"
            sx={(theme) => ({
              fontWeight: 600,
              color:
                theme.palette[tone][
                  theme.palette.mode === 'dark' ? 'light' : 'dark'
                ],
            })}
          >
            {orderStatusText(status)}
          </Typography>
        </Box>
        <Button
          size="small"
          color="inherit"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          endIcon={
            <ExpandMoreRounded
              sx={{ transform: expanded ? 'rotate(180deg)' : 'none' }}
            />
          }
          sx={{ color: 'text.secondary', '& .MuiButton-endIcon': { ml: 0.25 } }}
        >
          {expanded ? '收起' : '详情'}
        </Button>
      </Stack>
      {expanded && (
        <Stack
          spacing={0.75}
          sx={{
            mt: 1.5,
            py: 1.25,
            px: 1.75,
            bgcolor: 'action.hover',
            borderRadius: '12px',
          }}
        >
          {details.map(([label, value]) =>
            value ? (
              <Stack
                key={label}
                direction="row"
                spacing={2}
                sx={{ justifyContent: 'space-between' }}
              >
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ flexShrink: 0 }}
                >
                  {label}
                </Typography>
                <Typography
                  variant="body2"
                  sx={{ overflowWrap: 'anywhere', userSelect: 'text' }}
                >
                  {value}
                </Typography>
              </Stack>
            ) : null,
          )}
        </Stack>
      )}
    </Box>
  )
}

const OrdersPage = () => {
  const {
    session,
    client,
    resourceCache,
    appConfig,
    remote,
    loadOrders,
    loadPlans,
  } = useXboard()
  const [busyTradeNo, setBusyTradeNo] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<
    'pay' | 'cancel' | 'refresh' | null
  >(null)
  const [payTarget, setPayTarget] = useState<XboardRecord | null>(null)
  const [cancelTarget, setCancelTarget] = useState<XboardRecord | null>(null)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>(
    'info',
  )

  const { tracker, state: checkoutState } = useOrderCheckout()

  // The user may have left the checkout screen to pay in a browser.
  useMount(() => {
    if (!session) return
    void tracker.resume()
    void Promise.all([loadOrders(true), loadPlans()]).catch(() => {
      setMessageType('error')
      setMessage('订单或支付方式加载失败，请刷新后重试。')
    })
  })

  const currency = String(
    appConfig?.payment_config?.currency ??
      appConfig?.currency ??
      remote.bootstrap?.payment_config?.currency ??
      'CNY',
  )
  const allOrders = useMemo(
    () => resourceCache.orders ?? [],
    [resourceCache.orders],
  )
  const orders = useMemo(() => allOrders.filter(isVisibleOrder), [allOrders])
  const pending = orders.filter(isPayableOrder)
  const history = orders.filter((order) => !isPayableOrder(order))
  const payment = usePaymentChoice(resourceCache.payments)
  const selectedPaymentValue = payment.value

  const continuePay = useLockFn(async (order: XboardRecord) => {
    if (!session) return
    const tradeNo = orderNumber(order)
    if (!tradeNo) return
    setBusyTradeNo(tradeNo)
    setBusyAction('pay')
    setMessageType('info')
    setMessage('')
    try {
      const free = isZeroAmount(order)
      if (orderAmount(order.total_amount) === undefined) {
        throw new Error('暂时无法确认应付金额，请刷新订单。')
      }
      if (!free && !selectedPaymentValue) {
        throw new Error('暂无可用支付方式，请刷新订单或联系客服。')
      }
      await tracker.continuePayment(tradeNo, free ? '' : selectedPaymentValue)
    } catch (error) {
      setMessageType('error')
      setMessage(
        error instanceof Error ? error.message : '支付失败，请稍后重试',
      )
    } finally {
      setBusyTradeNo(null)
      setBusyAction(null)
    }
  })

  const cancelOrder = useLockFn(async (order: XboardRecord) => {
    if (!session) return
    const tradeNo = orderNumber(order)
    if (!tradeNo) return
    setBusyTradeNo(tradeNo)
    setBusyAction('cancel')
    try {
      await client.cancelOrder(session.authData, tradeNo)
      if (!tracker.active()) return
      tracker.canceled(tradeNo)
      setMessageType('success')
      setMessage(`订单 ${tradeNo} 已提交取消`)
      await loadOrders(true).catch(() => {
        setMessageType('info')
        setMessage('订单已取消，请稍后刷新列表。')
      })
    } catch (error) {
      setMessageType('error')
      setMessage(error instanceof Error ? error.message : '取消订单失败')
    } finally {
      setBusyTradeNo(null)
      setBusyAction(null)
    }
  })

  const refreshOrders = useLockFn(async () => {
    setBusyAction('refresh')
    try {
      await Promise.all([loadOrders(true), loadPlans(true), tracker.resume()])
      setMessage('')
    } catch {
      setMessageType('error')
      setMessage('刷新失败，请稍后重试。')
    } finally {
      setBusyAction(null)
    }
  })

  if (!session) {
    return (
      <XboardPage title="订单">
        <XboardEmpty title="请先登录" description="登录后才能查看订单。" />
      </XboardPage>
    )
  }

  const busy = busyAction !== null || checkoutState.busy
  return (
    <XboardPage
      title="我的订单"
      subtitle={
        pending.length
          ? '已付款但状态还没更新？请先刷新订单，避免重复支付。'
          : '查看套餐购买和续费记录。'
      }
      action={
        <RefreshButton
          label="刷新订单"
          busy={busyAction === 'refresh'}
          disabled={busy}
          onClick={() => void refreshOrders()}
        />
      }
    >
      <Stack spacing={2}>
        <CheckoutNotice />
        {message && <Alert severity={messageType}>{message}</Alert>}

        {pending.map((order, index) => {
          const tradeNo = orderNumber(order)
          const free = isZeroAmount(order)
          const settled =
            checkoutState.tradeNo === tradeNo && checkoutState.retry !== 'check'
          return (
            <XboardPanel key={tradeNo || index}>
              <OrderSummary order={order} currency={currency} />
              <Divider sx={{ my: 2 }} />
              <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center', justifyContent: 'flex-end' }}
              >
                {free ? (
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mr: 'auto' }}
                  >
                    无需付款，确认后即可申请开通。
                  </Typography>
                ) : (
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Box sx={{ maxWidth: 260 }}>
                      <PaymentChoice choice={payment} disabled={busy} />
                    </Box>
                  </Box>
                )}
                <Button
                  color="inherit"
                  disabled={busy || !tradeNo || settled}
                  startIcon={
                    busyTradeNo === tradeNo && busyAction === 'cancel' ? (
                      <CircularProgress color="inherit" size={16} />
                    ) : undefined
                  }
                  sx={{ color: 'text.secondary' }}
                  onClick={() => setCancelTarget(order)}
                >
                  取消订单
                </Button>
                <Button
                  variant="contained"
                  disableElevation
                  startIcon={
                    busyTradeNo === tradeNo && busyAction === 'pay' ? (
                      <CircularProgress color="inherit" size={16} />
                    ) : undefined
                  }
                  sx={{ minHeight: 40, px: 2.75 }}
                  disabled={
                    busy ||
                    !tradeNo ||
                    settled ||
                    (!selectedPaymentValue && !free)
                  }
                  onClick={() => setPayTarget(order)}
                >
                  {free ? '确认开通' : '继续支付'}
                </Button>
              </Stack>
            </XboardPanel>
          )
        })}

        {history.length > 0 && (
          <XboardPanel title="订单记录">
            <Stack spacing={2} divider={<Divider />}>
              {history.map((order, index) => (
                <OrderSummary
                  key={orderNumber(order) || index}
                  order={order}
                  currency={currency}
                />
              ))}
            </Stack>
          </XboardPanel>
        )}
        {!orders.length &&
          (!resourceCache.orders && !message ? (
            <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 180 }}>
              <CircularProgress aria-label="正在加载订单" size={24} />
            </Box>
          ) : (
            <XboardEmpty
              title="暂无订单"
              description={
                allOrders.length
                  ? '当前没有待支付、开通中或已完成的订单。'
                  : '购买套餐后，可以在这里查看订单和支付状态。'
              }
            />
          ))}
      </Stack>
      <Dialog
        open={Boolean(payTarget)}
        onClose={() => setPayTarget(null)}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>
          {payTarget && isZeroAmount(payTarget)
            ? '确认开通套餐？'
            : '确认尚未付款？'}
        </DialogTitle>
        <DialogContent>
          {payTarget && (
            <Typography
              sx={{ overflowWrap: 'anywhere', fontWeight: 600, mb: 1 }}
            >
              {orderName(payTarget)} · {orderNumber(payTarget)}
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary">
            {payTarget && isZeroAmount(payTarget)
              ? '这笔订单无需付款，将先向服务器核对订单状态。'
              : '如果已经付款，请返回查询状态。继续后将先查单，仍待付款时会重新发起支付。'}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPayTarget(null)}>返回</Button>
          <Button
            variant="contained"
            disableElevation
            disabled={busy}
            onClick={() => {
              if (payTarget) void continuePay(payTarget)
              setPayTarget(null)
            }}
          >
            {payTarget && isZeroAmount(payTarget)
              ? '确认申请'
              : '确认未付款，继续支付'}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>要取消这笔订单吗？</DialogTitle>
        <DialogContent>
          {cancelTarget && (
            <Typography
              sx={{ overflowWrap: 'anywhere', fontWeight: 600, mb: 1 }}
            >
              {orderName(cancelTarget)} · {orderNumber(cancelTarget)}
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary">
            取消后需要重新下单。如果已经付款，请保留订单并刷新支付状态。
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCancelTarget(null)}>保留订单</Button>
          <Button
            variant="contained"
            disableElevation
            color="error"
            disabled={busy}
            onClick={() => {
              if (cancelTarget) void cancelOrder(cancelTarget)
              setCancelTarget(null)
            }}
          >
            确认取消
          </Button>
        </DialogActions>
      </Dialog>
    </XboardPage>
  )
}

export default OrdersPage
