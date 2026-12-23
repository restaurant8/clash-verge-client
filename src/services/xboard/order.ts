import type { XboardOrderCheckoutResult, XboardRecord } from './types'

export const getTradeNo = (order: unknown): string => {
  const record = order as XboardRecord | undefined
  const value =
    record?.trade_no ??
    record?.tradeNo ??
    record?.data?.trade_no ??
    record?.data?.tradeNo ??
    record?.data ??
    order
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value > 0 ? String(value) : ''
  if (typeof value !== 'string') return ''
  const id = value.trim()
  if (/^(0+|true|false|null|undefined|success|ok|fail|error)$/i.test(id))
    return ''
  return /^[a-z0-9][a-z0-9_.-]*$/i.test(id) ? id : ''
}

// Only a clear response from the order service establishes rejection. A
// timeout, an HTML gateway page or a malformed receipt needs a read-back.
export class OrderRejectedError extends Error {
  get pending() {
    return /未支付|待支付|未付款|待付款|未完成的订单|未结清|unpaid|pending order/i.test(
      this.message,
    )
  }
}

export function orderRejection(
  payload: unknown,
  httpStatus = 200,
  action: 'create' | 'checkout' = 'create',
) {
  if (!payload || typeof payload !== 'object') return
  const record = payload as XboardRecord
  const fields =
    record.errors && typeof record.errors === 'object'
      ? Object.values(record.errors).flat()
      : []
  const reason = [...fields, record.message, record.msg, record.error]
    .find((text): text is string => typeof text === 'string' && !!text.trim())
    ?.trim()
  const rejected =
    ['fail', 'failed', 'error', 'false'].includes(
      String(record.status).toLowerCase(),
    ) ||
    record.success === false ||
    (action === 'checkout' && record.data === false && !!reason) ||
    [400, 409, 422, 429].includes(httpStatus) ||
    [400, 409, 422, 429].includes(Number(record.code)) ||
    ((httpStatus === 500 || Number(record.code) === 500) &&
      /套餐|订单|支付|付款|优惠|周期|库存|售罄|续费|流量|余额|金额|限额|渠道|维护|unpaid|pending order/i.test(
        reason ?? '',
      ))
  if (!rejected) return
  const safe =
    reason &&
    reason.length <= 120 &&
    /[\u4e00-\u9fff]/.test(reason) &&
    !/[<>]|:\/\/|SQLSTATE|Bearer\s|token|password|exception|[\r\n]/i.test(
      reason,
    )
  if (action === 'checkout') {
    let detail = '暂时无法发起支付。'
    if (httpStatus === 429 || Number(record.code) === 429)
      detail = '操作太频繁，请稍后再试。'
    else if (/余额不足|insufficient (?:funds|balance)/i.test(reason ?? ''))
      detail = '账户余额不足，请更换支付方式。'
    else if (/限额|金额超限|超过.*上限|amount limit/i.test(reason ?? ''))
      detail = '金额超过支付限额，请更换支付方式。'
    else if (/维护|maintenance/i.test(reason ?? ''))
      detail = '当前支付渠道正在维护，请更换支付方式。'
    else if (/通道关闭|渠道关闭/.test(reason ?? ''))
      detail = '当前支付方式暂不可用，请更换支付方式。'
    else if (safe) detail = reason.replace(/[。！!，,\s]+$/, '') + '。'
    return new OrderRejectedError(detail + '请先核对订单，避免重复付款。')
  }
  if (httpStatus === 429)
    return new OrderRejectedError('操作太频繁，请稍后再试。')
  if (reason && /unpaid|pending order/i.test(reason))
    return new OrderRejectedError('你还有待支付的订单。')
  return new OrderRejectedError(
    safe ? reason : '暂时无法创建订单，请核对套餐和付费周期。',
  )
}

export function orderReviewMessage(
  orders: XboardRecord[] | undefined,
  pendingReported = false,
) {
  if (!orders)
    return '暂时查不到订单记录，请稍后在「我的订单」里刷新，先别重复下单。'
  if (
    orders.some(
      (order) => orderPhase(order.status ?? order.order_status) === 'payable',
    )
  )
    return '你还有待支付的订单。请先核对套餐和金额，再决定是否继续支付。'
  if (
    orders.some((order) => String(order.status ?? order.order_status) === '1')
  )
    return '有订单正在开通，请到「我的订单」查看进度，先别重复付款。'
  if (pendingReported)
    return '网站提示有未支付的订单，订单列表里暂时没找到。请刷新订单，仍找不到可联系在线客服。'
  return '暂未查到待支付的订单。请稍后刷新「我的订单」，确认后再下单。'
}

export const getPaymentId = (payment: unknown) => {
  if (!payment) return ''
  if (typeof payment === 'string' || typeof payment === 'number') {
    return String(payment)
  }
  if (typeof payment !== 'object') return ''

  const record = payment as XboardRecord
  const value =
    record.id ??
    record.payment_id ??
    record.paymentId ??
    record.method_id ??
    record.methodId ??
    record.value ??
    record.method ??
    record.payment

  return value === undefined || value === null ? '' : String(value)
}

export const getPaymentLabel = (payment: XboardRecord | undefined) => {
  if (!payment) return '默认支付'
  return String(
    payment.name ??
      payment.label ??
      payment.title ??
      payment.payment ??
      payment.method ??
      getPaymentId(payment) ??
      '默认支付',
  )
}

export const getUsablePayments = (payments: XboardRecord[]) =>
  payments.filter((payment) => {
    const enabled =
      payment.enable ??
      payment.enabled ??
      payment.status ??
      payment.is_enabled ??
      payment.available

    return getPaymentId(payment) && ![false, 0, '0', 'false'].includes(enabled)
  })

export const findPaymentById = (payments: XboardRecord[], id: string) =>
  payments.find((payment) => getPaymentId(payment) === id)

export const getDefaultPaymentId = (payments: XboardRecord[]) =>
  getPaymentId(getUsablePayments(payments)[0])

const isWebUrl = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

export const getCheckoutUrl = (
  checkout:
    | XboardOrderCheckoutResult
    | XboardRecord
    | string
    | null
    | undefined,
) => {
  if (typeof checkout === 'string') return isWebUrl(checkout) ? checkout : ''
  const record =
    checkout && typeof checkout === 'object' ? (checkout as XboardRecord) : {}
  const data = record.data

  if (isWebUrl(data)) return data
  if (isWebUrl(record.url)) return record.url
  if (isWebUrl(record.pay_url)) return record.pay_url
  if (isWebUrl(record.payment_url)) return record.payment_url
  if (isWebUrl(record.checkout_url)) return record.checkout_url

  if (data && typeof data === 'object') {
    const dataRecord = data as XboardRecord
    if (isWebUrl(dataRecord.url)) return dataRecord.url
    if (isWebUrl(dataRecord.pay_url)) return dataRecord.pay_url
    if (isWebUrl(dataRecord.payment_url)) return dataRecord.payment_url
    if (isWebUrl(dataRecord.checkout_url)) return dataRecord.checkout_url
  }

  return ''
}

export function checkoutHint(checkout: unknown) {
  const result =
    checkout && typeof checkout === 'object' && 'data' in checkout
      ? checkout.data
      : checkout
  // Balance and zero-cost orders can settle without opening a browser.
  if (result === true) return ''
  if (result === false) return '未能发起支付，请先核对订单，避免重复付款。'
  return '无法打开支付链接，请先核对订单，再更换支付方式或联系客服。'
}

export function orderPhase(value: unknown) {
  switch (String(value ?? '').toLowerCase()) {
    case '3':
      return 'complete'
    case '2':
    case '4':
    case 'cancelled':
    case 'canceled':
      return 'closed'
    case '0':
    case 'pending':
    case 'unpaid':
      return 'payable'
    default:
      return 'unconfirmed'
  }
}

// Some endpoints wrap status in data. Never use a boolean checkout receipt or
// a status for another trade as permission to pay or cancel this one.
export function checkedOrderStatus(result: unknown, tradeNo: string) {
  const record = result as XboardRecord | undefined
  for (const item of [record, record?.data]) {
    if (item && typeof item === 'object') {
      if (
        (item.trade_no != null || item.tradeNo != null) &&
        getTradeNo(item) !== tradeNo
      )
        return ''
    }
  }
  const status =
    record?.data?.status ??
    record?.data?.order_status ??
    record?.order_status ??
    record?.status ??
    record?.data ??
    result
  if (typeof status !== 'string' && typeof status !== 'number') return ''
  return String(status).toLowerCase()
}

export const orderStatus = (order: XboardRecord) =>
  String(order.status ?? order.order_status ?? '').toLowerCase()

export const isOpenOrder = (order: XboardRecord) =>
  orderPhase(orderStatus(order)) === 'payable' || orderStatus(order) === '1'

// The list may arrive later than either the receipt or the status check.
// Enrich the exact order only and don't turn a paid or closed order back into
// a payable one when an older read wins the network race.
export function trackedOrder(
  receipt: XboardRecord | undefined,
  orders: XboardRecord[] | undefined,
) {
  if (!receipt || !getTradeNo(receipt)) return
  const listed = orders?.find(
    (item) => getTradeNo(item) === getTradeNo(receipt),
  )
  if (!listed) return receipt
  const keepStatus =
    !isOpenOrder(receipt) ||
    (orderStatus(receipt) === '1' &&
      orderPhase(orderStatus(listed)) === 'payable')
  return {
    ...receipt,
    ...listed,
    status: keepStatus
      ? orderStatus(receipt)
      : orderStatus(listed) || orderStatus(receipt),
  }
}

export const getCheckoutMessage = (
  checkout: XboardOrderCheckoutResult | XboardRecord | null | undefined,
) => {
  const record =
    checkout && typeof checkout === 'object' ? (checkout as XboardRecord) : {}
  const data = record.data
  if (typeof record.message === 'string') return record.message
  if (typeof record.msg === 'string') return record.msg
  if (data && typeof data === 'object') {
    const dataRecord = data as XboardRecord
    if (typeof dataRecord.message === 'string') return dataRecord.message
    if (typeof dataRecord.msg === 'string') return dataRecord.msg
  }
  return ''
}
