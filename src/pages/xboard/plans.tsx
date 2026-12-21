import { RefreshRounded, ReceiptLongOutlined } from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  MenuItem,
  Radio,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'

import { PendingOrderPanel } from '@/components/xboard/order-payment'
import { XboardPage } from '@/components/xboard/xboard-page'
import {
  XboardActionButton,
  XboardEmpty,
  XboardPanel,
} from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import {
  checkedOrderStatus,
  findPaymentById,
  getDefaultPaymentId,
  getPaymentId,
  getPaymentLabel,
  getTradeNo,
  getUsablePayments,
  isOpenOrder,
  OrderRejectedError,
  trackedOrder,
  orderPhase,
  orderReviewMessage,
} from '@/services/xboard/order'
import type { XboardRecord } from '@/services/xboard/types'

import { getId } from './utils'

const PERIODS = [
  ['month_price', '月付'],
  ['quarter_price', '季付'],
  ['half_year_price', '半年'],
  ['year_price', '年付'],
  ['two_year_price', '两年'],
  ['three_year_price', '三年'],
  ['onetime_price', '一次性'],
  ['reset_price', '重置流量'],
] as const

type CouponTarget = {
  planId: string | number
  period: string
  planName: string
}

type CouponPreview = CouponTarget & {
  code: string
  coupon: XboardRecord
}

const couponPreviewKey = (planId: string | number, period: string) =>
  `${String(planId)}::${period}`

const availablePeriods = (plan: any) =>
  PERIODS.filter(([key]) => Number(plan[key] ?? 0) > 0)

const PERIOD_ALIASES: Record<string, (typeof PERIODS)[number][0]> = {
  月: 'month_price',
  月付: 'month_price',
  季: 'quarter_price',
  季付: 'quarter_price',
  半年: 'half_year_price',
  半年付: 'half_year_price',
  年: 'year_price',
  年付: 'year_price',
  '2年': 'two_year_price',
  两年: 'two_year_price',
  '3年': 'three_year_price',
  三年: 'three_year_price',
  一次: 'onetime_price',
  一次性: 'onetime_price',
  流量包: 'reset_price',
  重置: 'reset_price',
}

const parseDefaultPeriods = (raw: unknown): Record<string, string> => {
  if (!raw) return {}
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).flatMap(([planId, period]) => {
        const text = String(period ?? '').trim()
        const key = PERIOD_ALIASES[text] || text
        return PERIODS.some(([candidate]) => candidate === key)
          ? [[String(planId), key]]
          : []
      }),
    )
  } catch {
    return {}
  }
}

const asRecord = (value: unknown): XboardRecord =>
  value && typeof value === 'object' ? (value as XboardRecord) : {}

const numberValue = (value: unknown) => {
  const number = Number(value ?? 0)
  return Number.isFinite(number) ? number : 0
}

const formatMoney = (value: unknown, currency = 'CNY') =>
  new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    maximumFractionDigits: 2,
  }).format(numberValue(value) / 100)

const hasValue = (value: unknown) =>
  value !== undefined && value !== null && value !== ''

const boolFrom = (value: unknown, fallback = true) => {
  if (!hasValue(value)) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase())
  }
  return fallback
}

const pickBool = (fallback: boolean, ...values: unknown[]) => {
  const value = values.find(hasValue)
  return boolFrom(value, fallback)
}

const getCurrentPlanId = (subscribeInfo: XboardRecord | undefined) =>
  subscribeInfo?.plan_id ?? subscribeInfo?.plan?.id

const isSubscriptionActive = (subscribeInfo: XboardRecord | undefined) => {
  if (!subscribeInfo || !getCurrentPlanId(subscribeInfo)) return false
  const expiredAt = subscribeInfo.expired_at
  if (expiredAt === null) return true
  const timestamp = Number(expiredAt ?? 0)
  return timestamp === 0 || timestamp > Math.floor(Date.now() / 1000)
}

const formatPlanMonthlyTraffic = (value: unknown) => {
  const amount = numberValue(value)
  return `${new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: 2,
  }).format(amount)} GB`
}

const getCouponPayload = (value: unknown) => {
  const result = asRecord(value)
  const data = asRecord(result.data)
  return Object.keys(data).length ? data : result
}

const getCouponDiscount = (price: unknown, coupon: XboardRecord) => {
  const rawPrice = numberValue(price)
  const type = Number(coupon.type ?? coupon.discount_type ?? 0)
  const value = numberValue(coupon.value ?? coupon.discount_value)

  if (type === 1) return Math.min(rawPrice, Math.max(0, value))
  if (type === 2) {
    return Math.min(rawPrice, Math.max(0, Math.round(rawPrice * (value / 100))))
  }
  return 0
}

const getDiscountedPrice = (price: unknown, coupon?: XboardRecord) => {
  const rawPrice = numberValue(price)
  if (!coupon) return rawPrice
  return Math.max(0, rawPrice - getCouponDiscount(rawPrice, coupon))
}

const getEstimatedBalanceDeduction = (amount: unknown, balance: unknown) =>
  Math.min(Math.max(0, numberValue(amount)), Math.max(0, numberValue(balance)))

const getOrderAmount = (order: unknown, key: string) => {
  const record = asRecord(order)
  const data = asRecord(record.data)
  return Math.max(0, numberValue(record[key] ?? data[key]))
}

const describeOrderSettlement = (
  order: XboardRecord | undefined,
  currency = 'CNY',
) => {
  if (!order || !Object.keys(order).length) return ''

  const parts: string[] = []
  const discountAmount = getOrderAmount(order, 'discount_amount')
  const surplusAmount = getOrderAmount(order, 'surplus_amount')
  const balanceAmount = getOrderAmount(order, 'balance_amount')
  const refundAmount = getOrderAmount(order, 'refund_amount')
  const totalAmount = getOrderAmount(order, 'total_amount')

  if (discountAmount > 0) {
    parts.push(`优惠 ${formatMoney(discountAmount, currency)}`)
  }
  if (surplusAmount > 0) {
    parts.push(`套餐折抵 ${formatMoney(surplusAmount, currency)}`)
  }
  if (balanceAmount > 0) {
    parts.push(`余额抵扣 ${formatMoney(balanceAmount, currency)}`)
  }
  if (refundAmount > 0) {
    parts.push(`返还余额 ${formatMoney(refundAmount, currency)}`)
  }
  parts.push(`剩余应付 ${formatMoney(totalAmount, currency)}`)

  return parts.join('，')
}

const describeCoupon = (coupon: XboardRecord, currency?: string) => {
  const type = Number(coupon.type ?? coupon.discount_type ?? 0)
  const value = numberValue(coupon.value ?? coupon.discount_value)

  if (type === 1) return `立减 ${formatMoney(value, currency)}`
  if (type === 2) return `优惠 ${value}%`
  return '优惠码可用'
}

const PlansPage = () => {
  const navigate = useNavigate()
  const {
    session,
    client,
    userInfo,
    subscribeInfo,
    appConfig,
    remote,
    payment,
    beginPayment,
    accountHydrated,
    lastError,
    resourceCache,
    loadPlans,
    loadOrders,
  } = useXboard()
  const tracked = trackedOrder(payment.order, resourceCache.orders)
  const pending = tracked && isOpenOrder(tracked) ? tracked : undefined
  const [periodByPlan, setPeriodByPlan] = useState<Record<string, string>>({})
  const [selectedId, setSelectedId] = useState('')
  const [coupon, setCoupon] = useState('')
  const [selectedPayment, setSelectedPayment] = useState('')
  const [busyPlan, setBusyPlan] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [reviewOrder, setReviewOrder] = useState(false)
  const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>(
    'info',
  )
  const [couponMessage, setCouponMessage] = useState('')
  const [couponMessageType, setCouponMessageType] = useState<
    'success' | 'error' | 'info'
  >('info')
  const [refreshingPlans, setRefreshingPlans] = useState(false)
  const [detailPlan, setDetailPlan] = useState<string | null>(null)
  const [checkingCoupon, setCheckingCoupon] = useState(false)
  const [checkedCoupons, setCheckedCoupons] = useState<
    Record<string, CouponPreview>
  >({})

  useEffect(() => {
    void loadPlans().catch(() => {
      setMessageType('error')
      setMessage('套餐加载失败，请刷新后重试')
    })
  }, [loadPlans])

  const plans = useMemo(() => resourceCache.plans ?? [], [resourceCache.plans])
  const defaultPeriods = useMemo(
    () => parseDefaultPeriods(remote.remoteConfig.plan_default_periods),
    [remote.remoteConfig.plan_default_periods],
  )
  const selectedPeriod = useCallback(
    (plan: any, key: string) => {
      const periods = availablePeriods(plan)
      const preferred = defaultPeriods[key]
      return (
        periods.find(([period]) => period === periodByPlan[key])?.[0] ||
        periods.find(([period]) => period === preferred)?.[0] ||
        periods[0]?.[0] ||
        ''
      )
    },
    [periodByPlan, defaultPeriods],
  )
  const payments = useMemo(
    () => getUsablePayments(resourceCache.payments ?? []),
    [resourceCache.payments],
  )
  const defaultPayment = useMemo(
    () => getDefaultPaymentId(payments),
    [payments],
  )
  const selectedPaymentValue = findPaymentById(payments, selectedPayment)
    ? selectedPayment
    : defaultPayment
  const accountBalance = numberValue(userInfo?.balance)
  const currency = String(
    appConfig?.payment_config?.currency ??
      appConfig?.currency ??
      remote.bootstrap?.payment_config?.currency ??
      'CNY',
  )
  const planChangeEnabled = pickBool(
    true,
    appConfig?.features?.plan_change_enable,
    appConfig?.business_rules?.plan_change_enable,
    remote.bootstrap?.features?.plan_change_enable,
  )
  const surplusEnabled = pickBool(
    false,
    appConfig?.features?.surplus_enable,
    appConfig?.business_rules?.surplus_enable,
    remote.bootstrap?.features?.surplus_enable,
  )
  const currentPlanId = getCurrentPlanId(subscribeInfo)
  const activeSubscription = isSubscriptionActive(subscribeInfo)
  const isPlanChangeOrder = (planId: unknown, period: string) =>
    activeSubscription &&
    period !== 'reset_price' &&
    hasValue(currentPlanId) &&
    hasValue(planId) &&
    String(currentPlanId) !== String(planId)

  const couponTargets = useMemo<CouponTarget[]>(() => {
    const targets: CouponTarget[] = []
    for (let index = 0; index < plans.length; index += 1) {
      const plan = plans[index]
      const planId = getId(plan)
      if (planId === undefined || planId === null) continue
      const key = String(planId)
      const period = selectedPeriod(plan, key)
      if (period) {
        targets.push({
          planId,
          period,
          planName: String(plan.name ?? `套餐 ${index + 1}`),
        })
      }
    }
    return targets
  }, [selectedPeriod, plans])

  const verifyCoupon = async (
    target: CouponTarget | null,
    interactive: boolean,
    updatePreview = true,
  ): Promise<CouponPreview | null> => {
    if (!session) return null

    const code = coupon.trim()
    if (!code) {
      if (interactive) {
        setCouponMessageType('error')
        setCouponMessage('请先输入优惠码')
      }
      return null
    }

    if (!target) {
      if (interactive) {
        setCouponMessageType('error')
        setCouponMessage('请选择可购买套餐后再检查优惠码')
      }
      return null
    }

    if (interactive) {
      setCheckingCoupon(true)
      setCouponMessageType('info')
      setCouponMessage(`正在按 ${target.planName} 检查优惠码`)
    }

    try {
      const result = await client.checkCoupon(session.authData, {
        plan_id: target.planId,
        period: target.period,
        code,
      })
      const couponData = getCouponPayload(result?.data ?? result)
      const backendMessage =
        result?.message ||
        couponData.message ||
        couponData.name ||
        couponData.code
      const backendText =
        typeof backendMessage === 'string' ? backendMessage : ''
      const preview = {
        ...target,
        code,
        coupon: couponData,
      }
      if (updatePreview) {
        setCheckedCoupons((prev) => ({
          ...prev,
          [couponPreviewKey(target.planId, target.period)]: preview,
        }))
      }
      if (interactive) {
        setCouponMessageType('success')
        setCouponMessage(
          String(
            backendText &&
              backendText !== '操作成功' &&
              backendText.toLowerCase() !== 'success'
              ? backendText
              : `已应用优惠：${describeCoupon(couponData)}`,
          ),
        )
      }
      return preview
    } catch (error) {
      if (target && updatePreview) {
        setCheckedCoupons((prev) => {
          const next = { ...prev }
          delete next[couponPreviewKey(target.planId, target.period)]
          return next
        })
      }
      if (interactive) {
        setCouponMessageType('error')
        setCouponMessage(
          error instanceof Error ? error.message : '优惠码不可用，请检查后重试',
        )
      }
      throw error
    } finally {
      if (interactive) {
        setCheckingCoupon(false)
      }
    }
  }

  const checkCoupon = useLockFn(async () => {
    if (!coupon.trim()) {
      setCouponMessageType('error')
      setCouponMessage('请先输入优惠码')
      return
    }

    if (!couponTargets.length) {
      setCouponMessageType('error')
      setCouponMessage('请选择可购买套餐后再检查优惠码')
      return
    }

    setCheckingCoupon(true)
    setCouponMessageType('info')
    setCouponMessage(`正在检查 ${couponTargets.length} 个套餐周期`)

    const previews: Record<string, CouponPreview> = {}
    const failures: string[] = []

    try {
      for (const target of couponTargets) {
        try {
          const preview = await verifyCoupon(target, false, false)
          if (preview) {
            previews[couponPreviewKey(target.planId, target.period)] = preview
          }
        } catch {
          failures.push(target.planName)
        }
      }

      setCheckedCoupons(previews)

      const appliedPreviews = Object.values(previews)
      if (!appliedPreviews.length) {
        setCouponMessageType('error')
        setCouponMessage('优惠码不适用于当前可购买套餐')
        return
      }

      setCouponMessageType('success')
      setCouponMessage(
        `已应用优惠：${describeCoupon(appliedPreviews[0].coupon)}，适用于 ${
          appliedPreviews.length
        } 个套餐周期${
          failures.length ? `，${failures.length} 个套餐不可用` : ''
        }`,
      )
    } finally {
      setCheckingCoupon(false)
    }
  })

  const checkout = useLockFn(async (plan: any) => {
    if (!session || pending) return
    const planId = getId(plan)
    const planKey = String(planId)
    const period = selectedPeriod(plan, planKey)
    if (!period) return
    const paymentTask = beginPayment()
    if (!paymentTask) return
    let submitted = false
    let tradeNo = ''
    const planChangeOrder = isPlanChangeOrder(planId, period)
    let couponForOrder: XboardRecord | undefined
    const planCurrency = String(plan.currency ?? currency)

    setBusyPlan(planKey)
    setMessageType('info')
    setMessage('')
    try {
      if (planChangeOrder && !planChangeEnabled) {
        throw new Error('后台当前关闭更换订阅，请联系客服处理')
      }

      if (coupon.trim()) {
        setMessage('正在校验优惠码')
        const verifiedCoupon = await verifyCoupon(
          {
            planId,
            planName: String(plan.name ?? '当前套餐'),
            period,
          },
          false,
        )
        couponForOrder = verifiedCoupon?.coupon
        setMessage(
          planChangeOrder && surplusEnabled
            ? '优惠码校验通过，正在按后台折抵规则创建订单'
            : '优惠码校验通过，正在创建订单',
        )
      } else {
        setMessage(
          planChangeOrder && surplusEnabled
            ? '正在按后台折抵规则创建订单'
            : '正在创建订单',
        )
      }

      const estimatedPrice = getDiscountedPrice(plan[period], couponForOrder)
      const estimatedBalanceDeduction = getEstimatedBalanceDeduction(
        estimatedPrice,
        accountBalance,
      )
      const estimatedPayable = Math.max(
        0,
        estimatedPrice - estimatedBalanceDeduction,
      )
      if (
        !selectedPaymentValue &&
        estimatedPayable > 0 &&
        !(planChangeOrder && surplusEnabled)
      ) {
        throw new Error('当前没有可用支付方式，账户余额不足以覆盖该订单')
      }

      if (!paymentTask.current()) return
      submitted = true
      const order = await client.saveOrder(session.authData, {
        plan_id: planId,
        period,
        coupon_code: coupon.trim() || undefined,
      })
      tradeNo = getTradeNo(order)
      if (!tradeNo) throw new Error('没有收到订单号')
      if (!paymentTask.current()) return
      const detail = asRecord(
        await client.orderDetail(session.authData, tradeNo).catch(() => ({})),
      )
      if (!paymentTask.current()) return
      const orderDetail = asRecord(detail.data ?? detail)
      const detailNo = getTradeNo(orderDetail)
      if (detailNo && detailNo !== tradeNo) throw new Error('订单号不一致')
      let status = orderDetail.status ?? orderDetail.order_status
      if (status == null) {
        const check = await client.checkOrder(session.authData, tradeNo)
        if (!paymentTask.current()) return
        status = checkedOrderStatus(check, tradeNo)
      }
      const receipt = {
        ...orderDetail,
        trade_no: tradeNo,
        plan: orderDetail.plan ?? { name: orderDetail.plan_name ?? plan.name },
        period: orderDetail.period ?? period,
        currency:
          orderDetail.currency ?? orderDetail.plan?.currency ?? planCurrency,
        status,
      }
      const phase = orderPhase(status)
      if (String(status) === '1' || phase === 'complete') {
        setMessage('')
        paymentTask.confirm(receipt)
        return
      }
      if (phase !== 'payable') {
        await loadOrders(true).catch(() => {})
        if (!paymentTask.current()) return
        setReviewOrder(true)
        setMessage(
          phase === 'closed'
            ? '这笔订单已关闭，请查看订单详情。'
            : '暂时无法确认订单状态，请先核对订单。',
        )
        paymentTask.finish()
        return
      }
      void loadOrders(true).catch(() => {})
      const settlement = describeOrderSettlement(orderDetail, planCurrency)
      const remainingAmount =
        Object.keys(orderDetail).length > 0
          ? getOrderAmount(orderDetail, 'total_amount')
          : undefined
      const needsPayment = remainingAmount === undefined || remainingAmount > 0

      if (needsPayment && !selectedPaymentValue) {
        setReviewOrder(true)
        setMessage(
          '订单已创建，暂时没有可用的支付方式。请稍后到「我的订单」继续支付。',
        )
        paymentTask.finish()
        return
      }

      setMessage(settlement ? '订单 ' + tradeNo + ' · ' + settlement : '')
      await paymentTask.pay(receipt, selectedPaymentValue)
      setMessage('')
    } catch (error) {
      if (!paymentTask.current()) return
      const rejected = error instanceof OrderRejectedError
      if (submitted && (!rejected || error.pending)) {
        // A missing receipt may still mean that the server created an order.
        // Read the account's latest orders, never infer a payment target from them.
        setMessage('正在核对最新订单…')
        const orders = await loadOrders(true).catch(() => undefined)
        if (!paymentTask.current()) return
        setReviewOrder(true)
        setMessageType('info')
        setMessage(
          tradeNo
            ? '已收到订单号，暂时无法确认支付状态。请到「我的订单」核对。'
            : orderReviewMessage(orders, rejected && error.pending),
        )
      } else {
        setMessageType('error')
        setMessage(error instanceof Error ? error.message : '暂时无法下单')
      }
      paymentTask.finish()
    } finally {
      setBusyPlan(null)
    }
  })

  const refreshPlans = useLockFn(async () => {
    setRefreshingPlans(true)
    try {
      await loadPlans(true)
      if (!reviewOrder) setMessage('')
    } catch {
      setMessageType('error')
      setMessage('套餐刷新失败，请稍后重试')
    } finally {
      setRefreshingPlans(false)
    }
  })

  const refreshPlanDetail = useLockFn(
    async (planId: string | number | undefined, key: string) => {
      if (!session) return
      setDetailPlan(key)
      setMessageType('info')
      setMessage('正在刷新套餐详情')
      try {
        await client.plans(session.authData, planId)
        await loadPlans(true)
        setMessageType('success')
        setMessage('套餐详情已刷新')
      } catch (error) {
        setMessageType('error')
        setMessage(error instanceof Error ? error.message : '套餐详情刷新失败')
      } finally {
        setDetailPlan(null)
      }
    },
  )

  const paymentLabel = useMemo(() => {
    if (!payments.length) return '暂无可用支付方式'
    return getPaymentLabel(findPaymentById(payments, selectedPaymentValue))
  }, [payments, selectedPaymentValue])

  const choice =
    plans.find((item) => String(getId(item)) === selectedId) ??
    plans.find((item) => String(getId(item)) === String(currentPlanId)) ??
    plans[0]
  const choiceId = getId(choice)
  const period = choice ? selectedPeriod(choice, String(choiceId)) : ''
  const periodLabel = PERIODS.find(([key]) => key === period)?.[1]
  const preview = checkedCoupons[couponPreviewKey(choiceId, period)]
  const appliedCoupon =
    preview?.code === coupon.trim() ? preview.coupon : undefined
  const price = numberValue(choice?.[period])
  const discounted = getDiscountedPrice(price, appliedCoupon)
  const balance = getEstimatedBalanceDeduction(discounted, accountBalance)
  const payable = Math.max(0, discounted - balance)
  const planCurrency = String(choice?.currency ?? currency)
  const changePlan = isPlanChangeOrder(choiceId, period)
  const blocked = changePlan && !planChangeEnabled
  const busy = !!busyPlan || checkingCoupon || payment.busy
  const isRenewal =
    String(currentPlanId) === String(choiceId) && period !== 'reset_price'
  const cta = blocked
    ? '暂不可更换'
    : busyPlan
      ? '处理中…'
      : period === 'reset_price'
        ? '重置流量并支付'
        : isRenewal
          ? '续费并支付'
          : '下单并支付'
  const money = (amount: number) => formatMoney(amount, planCurrency)
  const columns = {
    display: 'grid',
    alignItems: 'center',
    columnGap: 1.5,
    gridTemplateColumns:
      'minmax(160px, 1.8fr) minmax(80px, 1fr) 100px minmax(100px, 1fr) 30px',
    px: 2.5,
  }

  if (!session)
    return (
      <XboardPage title="套餐中心">
        <XboardEmpty
          title="请先登录"
          description="登录后才能查看套餐和创建订单。"
        />
      </XboardPage>
    )

  return (
    <XboardPage
      title="套餐中心"
      action={
        <Stack spacing={1} direction="row">
          <Button
            color="inherit"
            startIcon={<ReceiptLongOutlined />}
            onClick={() => navigate('/orders')}
          >
            查看订单
          </Button>
          <Button
            variant="outlined"
            disabled={refreshingPlans || busy}
            startIcon={
              refreshingPlans ? (
                <CircularProgress color="inherit" size={16} />
              ) : (
                <RefreshRounded />
              )
            }
            onClick={() => void refreshPlans()}
          >
            刷新套餐
          </Button>
        </Stack>
      }
    >
      <Stack spacing={2.25} sx={{ maxWidth: 1120, mx: 'auto' }}>
        {!accountHydrated && (
          <Alert severity="info">
            {lastError || '正在核对账户信息，请稍候再下单'}
          </Alert>
        )}
        {message && (
          <Alert
            severity={reviewOrder ? 'warning' : messageType}
            action={
              reviewOrder && (
                <Button
                  color="inherit"
                  size="small"
                  onClick={() => navigate('/orders')}
                >
                  核对订单
                </Button>
              )
            }
          >
            {message}
          </Alert>
        )}
        {pending && (
          <PendingOrderPanel order={pending} key={getTradeNo(pending)} />
        )}
        {!pending && payment.message && payment.severity !== 'success' && (
          <Alert severity={payment.severity}>{payment.message}</Alert>
        )}
        {activeSubscription && !planChangeEnabled && (
          <Alert severity="warning">
            目前只支持续费当前套餐，暂时无法更换套餐。
          </Alert>
        )}

        {choice ? (
          <>
            <XboardPanel sx={{ p: 0, overflowX: 'auto' }}>
              <Box sx={{ minWidth: 570 }}>
                <Box
                  sx={{
                    ...columns,
                    py: 1.5,
                    typography: 'caption',
                    color: 'text.secondary',
                    fontWeight: 550,
                    bgcolor: (theme) =>
                      theme.palette.mode === 'light' ? '#f9fbfa' : '#1e2d30',
                  }}
                >
                  <Box sx={{ pl: 0.5 }}>
                    {pending ? '套餐一览' : '选择套餐'}
                  </Box>
                  <span>每月流量</span>
                  <span>付费周期</span>
                  <Box sx={{ textAlign: 'right' }}>套餐价格</Box>
                </Box>
                {plans.map((plan, index) => {
                  const id = getId(plan)
                  const key = String(id)
                  const current = String(currentPlanId) === key
                  const selected = !pending && choice === plan
                  const name = String(plan.name ?? '套餐 ' + (index + 1))
                  const periods = availablePeriods(plan)
                  const rowPeriod = selectedPeriod(plan, key)
                  const unit = String(plan.currency ?? currency)
                  return (
                    <Box
                      key={key}
                      sx={{
                        ...columns,
                        py: 1.6,
                        minHeight: 48,
                        fontVariantNumeric: 'tabular-nums',
                        borderTop: '1px solid',
                        borderColor: 'divider',
                        bgcolor: selected ? 'action.selected' : undefined,
                        '&:hover': {
                          bgcolor: selected
                            ? 'action.selected'
                            : 'action.hover',
                        },
                        cursor: busy || pending ? 'default' : 'pointer',
                      }}
                      onClick={() => {
                        if (!busy && !pending) setSelectedId(key)
                      }}
                    >
                      <Stack
                        direction="row"
                        sx={{ alignItems: 'center', gap: 1, minWidth: 0 }}
                      >
                        {!pending && (
                          <Radio
                            size="small"
                            name="plan"
                            checked={selected}
                            disabled={busy}
                            sx={{ p: 0.25 }}
                            slotProps={{ input: { 'aria-label': name } }}
                            onChange={() => setSelectedId(key)}
                          />
                        )}
                        <Stack
                          direction="row"
                          sx={{
                            alignItems: 'center',
                            gap: 0.75,
                            flexWrap: 'wrap',
                            minWidth: 0,
                          }}
                        >
                          <Typography
                            variant="subtitle1"
                            sx={{ fontWeight: 650, overflowWrap: 'anywhere' }}
                          >
                            {name}
                          </Typography>
                          {current && (
                            <Box
                              component="span"
                              sx={{
                                py: 0.2,
                                px: 0.8,
                                fontSize: 11.5,
                                borderRadius: 1,
                                color: 'primary.main',
                                bgcolor: 'action.selected',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              当前套餐
                            </Box>
                          )}
                        </Stack>
                      </Stack>
                      <Typography variant="body2">
                        {formatPlanMonthlyTraffic(plan.transfer_enable)}
                      </Typography>
                      <TextField
                        select
                        size="small"
                        value={rowPeriod}
                        disabled={busy || !rowPeriod}
                        onClick={(event) => event.stopPropagation()}
                        slotProps={{
                          select: {
                            displayEmpty: true,
                            inputProps: { 'aria-label': name + '付费周期' },
                            renderValue: (value) =>
                              PERIODS.find(([key]) => key === value)?.[1] ??
                              '暂无周期',
                          },
                        }}
                        onChange={(e) => {
                          if (!pending) setSelectedId(key)
                          setCheckedCoupons({})
                          if (coupon.trim()) {
                            setCouponMessageType('info')
                            setCouponMessage('周期已变化，请重新检查优惠码')
                          }
                          setPeriodByPlan((prev) => ({
                            ...prev,
                            [key]: e.target.value,
                          }))
                        }}
                      >
                        {periods.map(([key, label]) => (
                          <MenuItem key={key} value={key}>
                            {label} · {formatMoney(plan[key], unit)}
                          </MenuItem>
                        ))}
                      </TextField>
                      <Typography
                        align="right"
                        sx={{
                          fontWeight: 600,
                          fontSize: 17,
                          letterSpacing: '-0.02em',
                        }}
                      >
                        {rowPeriod ? formatMoney(plan[rowPeriod], unit) : '—'}
                      </Typography>
                      <Tooltip title={'刷新' + name + '详情'}>
                        <IconButton
                          size="small"
                          aria-label={'刷新' + name + '详情'}
                          disabled={detailPlan !== null || busy}
                          onClick={(event) => {
                            event.stopPropagation()
                            void refreshPlanDetail(id, key)
                          }}
                        >
                          {detailPlan === key ? (
                            <CircularProgress size={15} />
                          ) : (
                            <RefreshRounded sx={{ fontSize: 17 }} />
                          )}
                        </IconButton>
                      </Tooltip>
                    </Box>
                  )
                })}
              </Box>
            </XboardPanel>

            {!pending && (
              <XboardPanel
                title="确认订单"
                action={
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    账户余额 {formatMoney(accountBalance, currency)}
                  </Typography>
                }
              >
                <Stack spacing={2}>
                  <Box
                    sx={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit,minmax(212px,1fr))',
                      gap: 2,
                      pt: 0.8,
                    }}
                  >
                    <TextField
                      label="支付方式"
                      select
                      size="small"
                      disabled={busy || !payments.length}
                      value={selectedPaymentValue}
                      fullWidth
                      slotProps={{
                        select: {
                          displayEmpty: true,
                          renderValue: () => paymentLabel,
                        },
                        inputLabel: { shrink: true },
                      }}
                      onChange={(event) =>
                        setSelectedPayment(event.target.value)
                      }
                    >
                      {payments.length ? (
                        payments.map((method) => {
                          const id = getPaymentId(method)
                          return (
                            <MenuItem key={id} value={id}>
                              {getPaymentLabel(method)}
                            </MenuItem>
                          )
                        })
                      ) : (
                        <MenuItem value="">暂无可用支付方式</MenuItem>
                      )}
                    </TextField>
                    <TextField
                      label="优惠码"
                      placeholder="选填"
                      size="small"
                      disabled={busy}
                      value={coupon}
                      fullWidth
                      onChange={(e) => {
                        setCoupon(e.target.value)
                        setCheckedCoupons({})
                        setCouponMessageType('info')
                        setCouponMessage(
                          e.target.value.trim() ? '下单时会先校验优惠码' : '',
                        )
                      }}
                      helperText={couponMessage}
                      color={
                        couponMessageType === 'success' ? 'success' : undefined
                      }
                      error={couponMessageType === 'error'}
                      slotProps={{
                        inputLabel: { shrink: true },
                        input: {
                          endAdornment: (
                            <InputAdornment position="end">
                              <Button
                                size="small"
                                sx={{ minWidth: 42 }}
                                disabled={
                                  busy ||
                                  !coupon.trim() ||
                                  !couponTargets.length
                                }
                                onClick={() => void checkCoupon()}
                              >
                                {checkingCoupon ? (
                                  <CircularProgress size={15} />
                                ) : (
                                  '检查'
                                )}
                              </Button>
                            </InputAdornment>
                          ),
                        },
                      }}
                    />
                  </Box>
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 2,
                      flexWrap: 'wrap',
                      borderTop: '1px solid',
                      borderColor: 'divider',
                      pt: 2,
                    }}
                  >
                    <Box sx={{ flex: '1 1 150px', minWidth: 0 }}>
                      <Typography
                        variant="body2"
                        sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}
                      >
                        {choice.name} · {periodLabel || '暂无周期'}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        component="div"
                      >
                        {price > discounted &&
                          '优惠 −' + money(price - discounted) + ' · '}
                        {balance > 0 && '余额抵扣 −' + money(balance) + ' · '}
                        {changePlan && surplusEnabled
                          ? '旧套餐折抵将在下单后计算'
                          : '最终金额以订单详情为准'}
                      </Typography>
                    </Box>
                    <Stack
                      direction="row"
                      sx={{ alignItems: 'center', gap: 2 }}
                    >
                      <Box sx={{ textAlign: 'right' }} aria-live="polite">
                        <Typography variant="caption" color="text.secondary">
                          预计应付
                        </Typography>
                        <Typography
                          sx={{
                            fontSize: 24,
                            lineHeight: 1.2,
                            fontWeight: 650,
                            letterSpacing: '-0.03em',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {period ? money(payable) : '—'}
                        </Typography>
                      </Box>
                      <XboardActionButton
                        disabled={
                          !period ||
                          !accountHydrated ||
                          !hasValue(choiceId) ||
                          busy ||
                          blocked
                        }
                        startIcon={
                          busyPlan ? (
                            <CircularProgress size={15} color="inherit" />
                          ) : undefined
                        }
                        sx={{ minHeight: 42, px: 3, fontSize: 14 }}
                        onClick={() =>
                          reviewOrder
                            ? navigate('/orders')
                            : void checkout(choice)
                        }
                      >
                        {reviewOrder ? '核对订单' : cta}
                      </XboardActionButton>
                    </Stack>
                  </Box>
                </Stack>
              </XboardPanel>
            )}
          </>
        ) : !resourceCache.plans && !message ? (
          <Box role="status" sx={{ py: 6, textAlign: 'center' }}>
            <CircularProgress size={24} />
          </Box>
        ) : (
          <XboardEmpty title="暂无套餐" description="当前暂无可购买套餐。" />
        )}
      </Stack>
    </XboardPage>
  )
}

export default PlansPage
