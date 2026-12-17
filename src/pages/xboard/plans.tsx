import {
  CheckCircleRounded,
  ExpandMoreRounded,
  LocalOfferRounded,
  PaymentRounded,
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
  FormControlLabel,
  InputAdornment,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { XboardPage } from '@/components/xboard/xboard-page'
import {
  XboardActionButton,
  XboardEmpty,
  XboardPanel,
} from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { formatCurrency as formatMoney } from '@/services/xboard/format'
import { getTradeNo } from '@/services/xboard/order'
import type { XboardRecord } from '@/services/xboard/types'

import { PaymentChoice, RefreshButton } from './commerce'
import { useOrderCheckout } from './use-order-checkout'
import { PERIODS, periodLabel, usePaymentChoice } from './use-payment-choice'
import { getId } from './utils'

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

const describePlan = (plan: XboardRecord) => {
  const details = []
  const traffic = numberValue(plan.transfer_enable)
  if (traffic > 0) details.push(traffic.toLocaleString('zh-CN') + ' GB 流量')
  if (numberValue(plan.device_limit) > 0)
    details.push(plan.device_limit + ' 台设备')
  if (numberValue(plan.speed_limit) > 0)
    details.push(plan.speed_limit + ' Mbps')
  return details.join(' · ')
}

const planDescription = (plan: XboardRecord) =>
  String(plan.content || '')
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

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
  const {
    session,
    client,
    userInfo,
    subscribeInfo,
    appConfig,
    remote,
    resourceCache,
    loadPlans,
    loadOrders,
  } = useXboard()
  const [periodByPlan, setPeriodByPlan] = useState<Record<string, string>>({})
  const [coupon, setCoupon] = useState('')
  const [chosenKey, setChosenKey] = useState('')
  const [couponOpen, setCouponOpen] = useState(false)
  const [detail, setDetail] = useState<XboardRecord | null>(null)
  const [busyPlan, setBusyPlan] = useState<string | null>(null)
  const [message, setMessage] = useState('')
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
      setMessage('套餐加载失败，请刷新重试。')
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
    [defaultPeriods, periodByPlan],
  )
  const payment = usePaymentChoice(resourceCache.payments)
  const selectedPaymentValue = payment.value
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
        setCouponMessage('没有可用的优惠，请检查优惠码或购买时长。')
        return
      }

      setCouponMessageType('success')
      setCouponMessage(
        failures.length
          ? `有 ${appliedPreviews.length} 个套餐支持该优惠码。`
          : '所选时长可使用该优惠码。',
      )
    } finally {
      setCheckingCoupon(false)
    }
  })

  const checkoutFlow = useOrderCheckout(setMessage, setMessageType)

  const checkout = useLockFn(async (plan: any) => {
    if (!session) return
    const planId = getId(plan)
    const planKey = String(planId)
    const period = selectedPeriod(plan, planKey)
    if (!period) throw new Error('该套餐没有可购买周期')
    const planChangeOrder = isPlanChangeOrder(planId, period)
    let couponForOrder: XboardRecord | undefined
    const planCurrency = String(plan.currency ?? currency)

    const submit = checkoutFlow.begin()
    setBusyPlan(planKey)
    setMessageType('info')
    setMessage('')
    try {
      if (planChangeOrder && !planChangeEnabled) {
        throw new Error('当前仅支持续费原套餐，暂时无法更换套餐。')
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
            ? '优惠码校验通过，正在计算原套餐抵扣金额'
            : '优惠码校验通过，正在创建订单',
        )
      } else {
        setMessage(
          planChangeOrder && surplusEnabled
            ? '正在计算原套餐抵扣金额'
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
        throw new Error(
          '余额不足，暂时没有可用的支付方式。请稍后刷新或联系客服。',
        )
      }

      const order = await client.saveOrder(session.authData, {
        plan_id: planId,
        period,
        coupon_code: coupon.trim() || undefined,
      })
      const tradeNo = getTradeNo(order)
      if (!tradeNo) throw new Error('订单创建失败，请稍后重试')
      void loadOrders(true).catch(() => {})
      const orderDetail = asRecord(
        await client.orderDetail(session.authData, tradeNo).catch(() => ({})),
      )
      const settlement = describeOrderSettlement(orderDetail, planCurrency)
      const remainingAmount =
        Object.keys(orderDetail).length > 0
          ? getOrderAmount(orderDetail, 'total_amount')
          : undefined
      const needsPayment = remainingAmount === undefined || remainingAmount > 0

      if (needsPayment && !selectedPaymentValue) {
        setMessageType('error')
        setMessage(
          `订单已创建：${tradeNo}${
            settlement ? `，${settlement}` : ''
          }，但当前没有可用支付方式，请在订单页稍后继续处理。`,
        )
        await loadOrders(true)
        return
      }

      setMessage(
        `订单已创建：${tradeNo}${settlement ? `，${settlement}` : ''}，正在确认支付`,
      )

      await submit(tradeNo, selectedPaymentValue)
    } catch (error) {
      setMessageType('error')
      setMessage(
        error instanceof Error ? error.message : '下单失败，请稍后重试',
      )
    } finally {
      setBusyPlan(null)
    }
  })

  const refreshPlans = useLockFn(async () => {
    setRefreshingPlans(true)
    try {
      await loadPlans(true)
      setMessage('')
      setCheckedCoupons({})
      if (coupon.trim()) {
        setCouponMessageType('info')
        setCouponMessage('套餐已刷新，请重新检查优惠码')
      }
    } catch {
      setMessageType('error')
      setMessage('暂时无法刷新套餐，请稍后重试。')
    } finally {
      setRefreshingPlans(false)
    }
  })

  const showPlanDetail = useLockFn(async (plan: XboardRecord) => {
    if (!session) return
    const id = getId(plan)
    setDetailPlan(String(id))
    try {
      const response = await client.plans(session.authData, id)
      const fresh = Array.isArray(response)
        ? response.find((item) => item && String(getId(item)) === String(id))
        : response
      setDetail({ ...plan, ...asRecord(fresh) })
    } catch {
      setDetail(plan)
      setMessageType('info')
      setMessage('暂时无法更新套餐详情，展示的是上次加载的内容。')
    } finally {
      setDetailPlan(null)
    }
  })

  if (!session) {
    return (
      <XboardPage title="套餐">
        <XboardEmpty
          title="请先登录"
          description="登录后即可查看和购买套餐。"
        />
      </XboardPage>
    )
  }

  const options = plans.map((plan, index) => {
    const planId = getId(plan)
    const key = String(planId ?? index)
    const periods = availablePeriods(plan)
    const period = selectedPeriod(plan, key)
    const current = activeSubscription && key === String(currentPlanId)
    const changing = isPlanChangeOrder(planId, period)
    const blocked = changing && !planChangeEnabled
    return {
      plan,
      key,
      period,
      periods,
      current,
      changing,
      blocked,
      name: String(plan.name ?? `套餐 ${index + 1}`),
      currency: String(plan.currency ?? currency),
      price: numberValue(plan[period]),
      canOrder: hasValue(planId) && Boolean(period) && !blocked,
    }
  })
  const selected =
    options.find((option) => option.key === chosenKey) ??
    options.find((option) => option.current && option.canOrder) ??
    options.find((option) => option.canOrder) ??
    options[0]
  const preview =
    selected && checkedCoupons[couponPreviewKey(selected.key, selected.period)]
  const appliedCoupon =
    preview?.code === coupon.trim() ? preview.coupon : undefined
  const discounted = getDiscountedPrice(selected?.price, appliedCoupon)
  const discount = numberValue(selected?.price) - discounted
  const balanceDeduction = getEstimatedBalanceDeduction(
    discounted,
    accountBalance,
  )
  const estimated = Math.max(0, discounted - balanceDeduction)
  const money = (value: number) => formatMoney(value, selected?.currency)
  const busy = busyPlan !== null || checkingCoupon || refreshingPlans

  return (
    <XboardPage
      title="选择套餐"
      subtitle="选好套餐和时长，确认金额后再付款。"
      action={
        <RefreshButton
          label="刷新套餐"
          busy={refreshingPlans}
          disabled={busy}
          onClick={() => void refreshPlans()}
        />
      }
    >
      <Stack spacing={2}>
        {message && <Alert severity={messageType}>{message}</Alert>}
        {!selected && !resourceCache.plans && !message ? (
          <CircularProgress
            size={24}
            aria-label="正在加载套餐"
            sx={{ alignSelf: 'center', mt: 4 }}
          />
        ) : !selected ? (
          <XboardEmpty
            title="暂无可购买的套餐"
            description="请稍后刷新，或联系客服了解详情。"
          />
        ) : (
          <Box
            sx={{
              display: 'grid',
              gap: 2,
              alignItems: 'start',
              gridTemplateColumns: {
                xs: 'minmax(0, 1fr)',
                sm: 'minmax(0, 1fr) minmax(288px, 0.96fr)',
              },
            }}
          >
            <RadioGroup
              aria-label="选择套餐"
              value={selected.key}
              onChange={(_, key) => setChosenKey(key)}
              sx={{ gap: 1.5 }}
            >
              {options.map((option) => {
                const active = selected.key === option.key
                return (
                  <FormControlLabel
                    key={option.key}
                    value={option.key}
                    disabled={busy || detailPlan !== null}
                    control={
                      <Radio
                        size="small"
                        checkedIcon={<CheckCircleRounded />}
                        sx={{ p: 0 }}
                      />
                    }
                    disableTypography
                    sx={(theme) => ({
                      alignItems: 'flex-start',
                      gap: 1.25,
                      p: 2,
                      m: 0,
                      minWidth: 0,
                      borderRadius: '16px',
                      border: '1px solid',
                      borderColor: active
                        ? 'primary.main'
                        : 'var(--panel-border-color)',
                      bgcolor: active
                        ? alpha(theme.palette.primary.main, 0.07)
                        : 'var(--surface-color)',
                      '&:hover': { borderColor: 'primary.main' },
                      '&:focus-within': {
                        outline: '2px solid',
                        outlineColor: 'primary.light',
                        outlineOffset: 2,
                      },
                    })}
                    label={
                      <Box component="span" sx={{ minWidth: 0, flex: 1 }}>
                        <Stack
                          component="span"
                          direction="row"
                          spacing={1}
                          useFlexGap
                          sx={{ alignItems: 'center', flexWrap: 'wrap' }}
                        >
                          <Typography
                            component="span"
                            sx={{
                              fontWeight: 750,
                              lineHeight: 1.35,
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {option.name}
                          </Typography>
                          {option.current && (
                            <Typography
                              component="span"
                              variant="caption"
                              color="primary"
                              sx={{ fontWeight: 700 }}
                            >
                              使用中
                            </Typography>
                          )}
                        </Stack>
                        <Typography
                          component="span"
                          variant="body2"
                          color="text.secondary"
                          sx={{ display: 'block', my: 0.75, fontSize: 13 }}
                        >
                          {describePlan(option.plan)}
                        </Typography>
                        {option.canOrder ? (
                          <Typography
                            component="span"
                            sx={{
                              fontSize: 20,
                              fontWeight: 750,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {formatMoney(option.price, option.currency)}
                            <Typography
                              component="span"
                              variant="caption"
                              color="text.secondary"
                              sx={{ ml: 1 }}
                            >
                              {periodLabel(option.period)}
                            </Typography>
                          </Typography>
                        ) : (
                          <Typography
                            component="span"
                            variant="body2"
                            color="text.secondary"
                          >
                            {option.blocked ? '暂不支持更换' : '暂不可购买'}
                          </Typography>
                        )}
                      </Box>
                    }
                  />
                )
              })}
            </RadioGroup>

            <XboardPanel
              title={
                <Box component="span" sx={{ overflowWrap: 'anywhere' }}>
                  {selected.name}
                </Box>
              }
              action={
                <Button
                  size="small"
                  disabled={busy || detailPlan !== null}
                  sx={{ flexShrink: 0 }}
                  onClick={() => void showPlanDetail(selected.plan)}
                >
                  {detailPlan ? '加载中…' : '套餐详情'}
                </Button>
              }
              sx={{
                position: { sm: 'sticky' },
                top: 0,
                minWidth: 0,
                maxHeight: { sm: 'calc(100vh - 60px)' },
                overflowY: 'auto',
                boxSizing: 'border-box',
              }}
            >
              <Stack spacing={1.75}>
                {selected.period && (
                  <TextField
                    select
                    size="small"
                    label="购买时长"
                    value={selected.period}
                    disabled={busy}
                    onChange={(event) => {
                      setCheckedCoupons({})
                      if (coupon.trim()) {
                        setCouponMessageType('info')
                        setCouponMessage('购买时长已变化，请重新检查优惠码')
                      }
                      setPeriodByPlan((prev) => ({
                        ...prev,
                        [selected.key]: event.target.value,
                      }))
                    }}
                  >
                    {selected.periods.map(([key, label]) => (
                      <MenuItem key={key} value={key}>
                        {label} · {money(selected.plan[key])}
                      </MenuItem>
                    ))}
                  </TextField>
                )}
                {selected.blocked ? (
                  <Alert severity="info">
                    当前仅支持续费原套餐，暂时无法更换。
                  </Alert>
                ) : !selected.canOrder ? (
                  <Alert severity="info">
                    暂时无法购买此套餐，请选择其他套餐。
                  </Alert>
                ) : (
                  <>
                    {estimated > 0 && (
                      <PaymentChoice choice={payment} disabled={busy} />
                    )}
                    <Stack spacing={1}>
                      <Button
                        size="small"
                        variant="text"
                        startIcon={<LocalOfferRounded />}
                        endIcon={
                          <ExpandMoreRounded
                            sx={{
                              transform: couponOpen ? 'rotate(180deg)' : 'none',
                            }}
                          />
                        }
                        aria-expanded={couponOpen}
                        sx={{ alignSelf: 'flex-start', px: 0.5 }}
                        onClick={() => setCouponOpen(!couponOpen)}
                      >
                        {appliedCoupon
                          ? '已使用优惠码'
                          : coupon.trim()
                            ? '查看优惠码'
                            : '使用优惠码'}
                      </Button>
                      {couponOpen && (
                        <TextField
                          size="small"
                          fullWidth
                          label="优惠码"
                          disabled={busy}
                          value={coupon}
                          onChange={(event) => {
                            setCoupon(event.target.value)
                            setCheckedCoupons({})
                            setCouponMessage('')
                          }}
                          helperText={
                            appliedCoupon
                              ? describeCoupon(appliedCoupon, selected.currency)
                              : couponMessage || undefined
                          }
                          color={
                            couponMessageType === 'success'
                              ? 'success'
                              : undefined
                          }
                          error={
                            Boolean(couponMessage) &&
                            couponMessageType === 'error'
                          }
                          slotProps={{
                            input: {
                              endAdornment: (
                                <InputAdornment position="end">
                                  <Button
                                    size="small"
                                    disabled={
                                      !coupon.trim() ||
                                      !couponTargets.length ||
                                      busy
                                    }
                                    onClick={() => void checkCoupon()}
                                  >
                                    {checkingCoupon ? '检查中…' : '检查'}
                                  </Button>
                                </InputAdornment>
                              ),
                            },
                          }}
                        />
                      )}
                      {coupon.trim() &&
                        !appliedCoupon &&
                        !checkingCoupon &&
                        (!couponOpen ||
                          !couponMessage ||
                          Object.keys(checkedCoupons).length > 0) && (
                          <Typography variant="caption" color="text.secondary">
                            {Object.keys(checkedCoupons).length
                              ? '此套餐暂不适用，请更换套餐或清空优惠码。'
                              : '下单时会核对优惠码，以下金额暂未计入优惠。'}
                          </Typography>
                        )}
                    </Stack>
                    <Divider />
                    {discount > 0 && (
                      <Stack
                        direction="row"
                        sx={{ justifyContent: 'space-between' }}
                      >
                        <Typography variant="body2" color="text.secondary">
                          优惠码抵扣
                        </Typography>
                        <Typography variant="body2" color="primary">
                          −{money(discount)}
                        </Typography>
                      </Stack>
                    )}
                    {balanceDeduction > 0 && (
                      <Stack
                        direction="row"
                        sx={{ justifyContent: 'space-between' }}
                      >
                        <Typography variant="body2" color="text.secondary">
                          余额自动抵扣
                        </Typography>
                        <Typography variant="body2" color="primary">
                          −{money(balanceDeduction)}
                        </Typography>
                      </Stack>
                    )}
                    <Stack
                      direction="row"
                      sx={{
                        justifyContent: 'space-between',
                        alignItems: 'baseline',
                      }}
                    >
                      <Typography variant="body2">预计应付</Typography>
                      <Typography
                        sx={{
                          fontSize: 26,
                          fontWeight: 800,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {money(estimated)}
                      </Typography>
                    </Stack>
                    <XboardActionButton
                      fullWidth
                      startIcon={
                        busyPlan === selected.key ? (
                          <CircularProgress color="inherit" size={16} />
                        ) : (
                          <PaymentRounded />
                        )
                      }
                      disabled={busy}
                      onClick={() => void checkout(selected.plan)}
                    >
                      {busyPlan === selected.key ? '正在处理…' : '下单并支付'}
                    </XboardActionButton>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ textAlign: 'center' }}
                    >
                      {selected.changing && surplusEnabled
                        ? '原套餐的剩余价值将在下单时抵扣，最终金额以订单为准。'
                        : '最终金额以订单为准。'}
                    </Typography>
                  </>
                )}
              </Stack>
            </XboardPanel>
          </Box>
        )}
      </Stack>
      {detail && (
        <Dialog open onClose={() => setDetail(null)} maxWidth="xs" fullWidth>
          <DialogTitle sx={{ overflowWrap: 'anywhere' }}>
            {detail.name || '套餐详情'}
          </DialogTitle>
          <DialogContent dividers>
            <Stack spacing={1.5}>
              <Typography variant="body2" color="text.secondary">
                {describePlan(detail)}
              </Typography>
              {planDescription(detail) && (
                <Typography
                  variant="body2"
                  sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
                >
                  {planDescription(detail)}
                </Typography>
              )}
              {availablePeriods(detail).map(([key, label]) => (
                <Stack
                  key={key}
                  direction="row"
                  sx={{ justifyContent: 'space-between' }}
                >
                  <Typography variant="body2">{label}</Typography>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {formatMoney(detail[key], detail.currency ?? currency)}
                  </Typography>
                </Stack>
              ))}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setDetail(null)}>关闭</Button>
          </DialogActions>
        </Dialog>
      )}
    </XboardPage>
  )
}

export default PlansPage
