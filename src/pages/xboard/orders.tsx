import {
  ArrowForwardRounded,
  RefreshRounded,
  ChevronRightRounded,
  SearchRounded,
  CloseRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogActions,
  DialogContent,
  Divider,
  IconButton,
  InputAdornment,
  Stack,
  Typography,
  TextField,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { OrderPaymentActions } from '@/components/xboard/order-payment'
import { RecordStatus, RecordEmpty } from '@/components/xboard/record-feedback'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import {
  formatCurrency,
  formatDateTime,
  currencyOf,
  orderAmount,
  periodText,
  planName,
  orderStatusText,
} from '@/services/xboard/format'
import {
  orderPhase,
  orderStatus as getOrderStatus,
  getTradeNo,
  isOpenOrder,
  trackedOrder,
} from '@/services/xboard/order'
import type { XboardRecord } from '@/services/xboard/types'

const isPayableOrder = (order: any) =>
  !!getTradeNo(order) && orderPhase(getOrderStatus(order)) === 'payable'

const orderKey = (order: XboardRecord) =>
  getTradeNo(order) || String(order.id ?? '')
const dateOf = (time: unknown) =>
  Number(time) > 0 ? formatDateTime(time) : '—'
const columns = {
  display: 'grid',
  px: 2.5,
  columnGap: 1.5,
  alignItems: 'center',
  gridTemplateColumns:
    'minmax(110px,1fr) minmax(98px,0.76fr) 72px minmax(74px,0.46fr) 66px',
}
function statusBadge(order: XboardRecord) {
  const state = getOrderStatus(order)
  const phase = orderPhase(state)
  const tone =
    phase === 'payable'
      ? 'warning.main'
      : phase === 'complete'
        ? 'primary.main'
        : state === '1'
          ? 'info.main'
          : 'text.secondary'
  return <RecordStatus label={orderStatusText(state)} tone={tone} />
}
function Line({ name, value }: { name: string; value: string }) {
  return (
    <Stack direction="row" sx={{ justifyContent: 'space-between', gap: 2 }}>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ whiteSpace: 'nowrap' }}
      >
        {name}
      </Typography>
      <Typography
        variant="body2"
        sx={{
          textAlign: 'right',
          userSelect: 'text',
          overflowWrap: 'anywhere',
        }}
      >
        {value}
      </Typography>
    </Stack>
  )
}

const OrdersPage = () => {
  const navigate = useNavigate()
  const location = useLocation()
  const { session, payment, resourceCache, loadOrders, loadPlans } = useXboard()
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>(
    'info',
  )

  const firstReadRef = useRef(true)
  useEffect(() => {
    // Show cached rows immediately, then refresh once on entering this page.
    if (!session) return
    const force = firstReadRef.current
    firstReadRef.current = false
    void Promise.all([loadOrders(force), loadPlans()]).catch(() => {
      setMessageType('error')
      setMessage('订单或支付方式加载失败，请刷新后重试')
    })
  }, [loadOrders, loadPlans, session])

  const recent = trackedOrder(payment.order, resourceCache.orders)
  const orders = resourceCache.orders ?? []
  const rows = recent
    ? [
        recent,
        ...orders.filter((item) => getTradeNo(item) !== getTradeNo(recent)),
      ]
    : orders
  const pendingCount = rows.filter(isPayableOrder).length

  const refreshOrders = useLockFn(async () => {
    setRefreshing(true)
    try {
      await Promise.all([loadOrders(true), loadPlans(true)])
      setMessage('')
    } catch {
      setMessageType('error')
      setMessage('刷新失败，已保留旧记录')
    } finally {
      setRefreshing(false)
    }
  })

  const [filter, setFilter] = useState('全部订单')
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState(() =>
    location.state?.showPayment && recent ? getTradeNo(recent) : '',
  )
  const focused = opened
    ? rows.find((item) => orderKey(item) === opened)
    : undefined
  const dismiss = () => {
    setOpened('')
  }
  const groups = ['全部订单', '待支付', '开通中', '已完成', '已关闭']
  const visible = rows.filter((order) => {
    const state = orderStatusText(getOrderStatus(order))
    const matches =
      filter === '全部订单' ||
      filter === state ||
      (filter === '已完成' && state === '支付成功') ||
      (filter === '已关闭' && orderPhase(getOrderStatus(order)) === 'closed')
    const term = query.toLowerCase().trim()
    return (
      matches &&
      (!term ||
        [orderKey(order), planName(order)].some((s) =>
          s.toLowerCase().includes(term),
        ))
    )
  })
  const orderAlert = (
    <>
      {message && (
        <Alert severity={messageType} onClose={() => setMessage('')}>
          {message}
        </Alert>
      )}
      {payment.message &&
        (!focused ||
          (!isOpenOrder(focused) && opened === getTradeNo(recent))) && (
          <Alert severity={payment.severity}>{payment.message}</Alert>
        )}
    </>
  )
  const amountDetails =
    focused &&
    [
      ['套餐优惠', focused.discount_amount],
      ['旧套餐折抵', focused.surplus_amount],
      ['余额抵扣', focused.balance_amount],
      ['手续费', focused.handling_amount],
      ['返还余额', focused.refund_amount],
    ].filter(([, value]) => Number(value) > 0)
  if (!session)
    return (
      <XboardPage title="我的订单">
        <XboardEmpty title="请先登录" description="登录后才能查看订单。" />
      </XboardPage>
    )
  return (
    <XboardPage
      title="我的订单"
      action={
        <Button
          variant="outlined"
          startIcon={
            refreshing ? <CircularProgress size={15} /> : <RefreshRounded />
          }
          disabled={refreshing}
          onClick={() => void refreshOrders()}
        >
          刷新订单
        </Button>
      }
    >
      <Stack spacing={2} sx={{ maxWidth: 1120, mx: 'auto' }}>
        {!focused && orderAlert}
        {!resourceCache.orders && !message && !recent ? (
          <Box role="status" sx={{ p: 6, textAlign: 'center' }}>
            <CircularProgress size={24} />
          </Box>
        ) : !rows.length ? (
          <RecordEmpty
            action={
              <Button
                variant="contained"
                endIcon={<ArrowForwardRounded />}
                onClick={() => navigate('/plans')}
              >
                查看套餐
              </Button>
            }
          />
        ) : (
          <>
            <Stack
              direction="row"
              sx={{
                alignItems: 'center',
                gap: 1,
                justifyContent: 'space-between',
                flexWrap: 'wrap',
              }}
            >
              <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap' }}>
                {groups.map((group) => (
                  <Button
                    key={group}
                    size="small"
                    aria-pressed={filter === group}
                    color={filter === group ? 'primary' : 'inherit'}
                    onClick={() => setFilter(group)}
                    sx={{
                      px: 1.4,
                      minWidth: 0,
                      bgcolor:
                        group === filter ? 'action.selected' : 'transparent',
                      fontWeight: group === filter ? 650 : 500,
                    }}
                  >
                    {group}
                    {group === '待支付' && pendingCount > 0 && (
                      <Box
                        component="span"
                        sx={{ ml: 0.75, color: 'warning.main', fontSize: 12 }}
                      >
                        {pendingCount}
                      </Box>
                    )}
                  </Button>
                ))}
              </Stack>
              <TextField
                size="small"
                placeholder="搜索套餐或订单号"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                sx={{ width: 214 }}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchRounded fontSize="small" />
                      </InputAdornment>
                    ),
                    endAdornment: query ? (
                      <IconButton
                        size="small"
                        aria-label="清空搜索"
                        onClick={() => setQuery('')}
                      >
                        <CloseRounded fontSize="small" />
                      </IconButton>
                    ) : undefined,
                  },
                }}
              />
            </Stack>
            <Box
              sx={{
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 3,
                overflow: 'hidden',
              }}
            >
              <Box
                sx={{
                  ...columns,
                  py: 1.55,
                  bgcolor: 'action.hover',
                  fontSize: 12.5,
                  color: 'text.secondary',
                }}
              >
                <span>套餐与订单号</span>
                <span>下单时间</span>
                <span>订单状态</span>
                <Box sx={{ textAlign: 'right' }}>订单金额</Box>
                <span />
              </Box>
              {visible.map((order, index) => {
                const key = orderKey(order)
                const pending = isPayableOrder(order)
                return (
                  <ButtonBase
                    key={key || index}
                    aria-label={(pending ? '去支付 ' : '查看详情 ') + key}
                    disabled={!key}
                    sx={{
                      ...columns,
                      py: 2,
                      width: '100%',
                      textAlign: 'left',
                      fontVariantNumeric: 'tabular-nums',
                      borderTop: '1px solid',
                      borderColor: 'divider',
                      '&:hover, &.Mui-focusVisible': {
                        bgcolor: 'action.selected',
                      },
                    }}
                    onClick={() => {
                      setMessage('')
                      setOpened(key)
                    }}
                  >
                    <Stack sx={{ minWidth: 0, gap: 0.4 }}>
                      <Typography noWrap sx={{ fontWeight: 600, fontSize: 14 }}>
                        {planName(order)}
                        {periodText(order) && ' · ' + periodText(order)}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        noWrap
                        title={key}
                      >
                        {key}
                      </Typography>
                    </Stack>
                    <Typography variant="caption" color="text.secondary">
                      {dateOf(order.created_at ?? order.createdAt)}
                    </Typography>
                    {statusBadge(order)}
                    <Typography
                      sx={{ fontWeight: 600, fontSize: 15, textAlign: 'right' }}
                    >
                      {orderAmount(order)}
                    </Typography>
                    <Stack
                      direction="row"
                      sx={{
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        color: pending ? 'primary.main' : 'text.secondary',
                        fontSize: 13,
                        fontWeight: pending ? 600 : 450,
                      }}
                    >
                      {pending ? '去支付' : '详情'}
                      <ChevronRightRounded sx={{ fontSize: 17 }} />
                    </Stack>
                  </ButtonBase>
                )
              })}
              {!visible.length && (
                <Stack sx={{ alignItems: 'center', py: 6 }} spacing={1}>
                  <Typography color="text.secondary" variant="body2">
                    没有匹配的订单
                  </Typography>
                  <Button
                    size="small"
                    onClick={() => {
                      setQuery('')
                      setFilter('全部订单')
                    }}
                  >
                    显示全部订单
                  </Button>
                </Stack>
              )}
            </Box>
          </>
        )}
      </Stack>
      <Dialog open={!!focused} fullWidth maxWidth="xs" onClose={dismiss}>
        {focused && (
          <>
            <DialogTitle
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              订单详情
              <IconButton aria-label="关闭详情" onClick={dismiss} size="small">
                <CloseRounded />
              </IconButton>
            </DialogTitle>
            <DialogContent>
              <Stack spacing={1.6} sx={{ fontVariantNumeric: 'tabular-nums' }}>
                <Stack
                  direction="row"
                  sx={{
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                  }}
                >
                  <Typography
                    sx={{
                      fontSize: 16,
                      fontWeight: 600,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {planName(focused)}
                    {periodText(focused) && ' · ' + periodText(focused)}
                  </Typography>
                  {statusBadge(focused)}
                </Stack>
                <Divider />
                <Line name="订单号" value={opened} />
                <Line
                  name="下单时间"
                  value={dateOf(focused.created_at ?? focused.createdAt)}
                />
                {!!focused.paid_at && (
                  <Line name="支付时间" value={dateOf(focused.paid_at)} />
                )}
                {focused.payment?.name && (
                  <Line name="支付方式" value={String(focused.payment.name)} />
                )}
                {amountDetails?.map(([name, amount]) => (
                  <Line
                    key={name}
                    name={name}
                    value={formatCurrency(amount, currencyOf(focused))}
                  />
                ))}
                <Divider />
                <Stack
                  direction="row"
                  sx={{ alignItems: 'center', justifyContent: 'space-between' }}
                >
                  <Typography variant="body2">
                    {isPayableOrder(focused) ? '待付金额' : '订单金额'}
                  </Typography>
                  <Typography sx={{ fontSize: 22, fontWeight: 650 }}>
                    {orderAmount(focused)}
                  </Typography>
                </Stack>
                {orderAlert}
                {isOpenOrder(focused) && getTradeNo(focused) && (
                  <OrderPaymentActions order={focused} key={opened} />
                )}
              </Stack>
            </DialogContent>
            {!isOpenOrder(focused) && (
              <DialogActions sx={{ px: 3, pb: 2.5 }}>
                <Button variant="outlined" onClick={dismiss}>
                  返回列表
                </Button>
              </DialogActions>
            )}
          </>
        )}
      </Dialog>
    </XboardPage>
  )
}
export default OrdersPage
