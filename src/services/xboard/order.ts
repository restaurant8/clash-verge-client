import type { XboardOrderCheckoutResult, XboardRecord } from './types'

export const getTradeNo = (order: unknown) => {
  const record = order as XboardRecord | undefined
  const value =
    typeof order === 'object'
      ? (record?.trade_no ??
        record?.tradeNo ??
        record?.data?.trade_no ??
        record?.data?.tradeNo)
      : order
  return typeof value === 'string' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
    ? String(value).trim()
    : ''
}

// Only explicit nonnegative minor-unit values are valid. Number(null) would
// otherwise turn an unavailable period or an incomplete order into a free one.
export const orderAmount = (value: unknown) => {
  if (
    typeof value !== 'number' &&
    !(typeof value === 'string' && /^\d+(?:\.0+)?$/.test(value.trim()))
  )
    return undefined
  const amount = Number(value)
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : undefined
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
    if (!getPaymentId(payment)) return false
    // XBoard's standard endpoint omits flags and lists enabled methods only.
    return ['enable', 'enabled', 'status', 'is_enabled', 'available'].every(
      (key) => {
        const value = payment[key]
        return (
          value === undefined ||
          value === true ||
          value === 1 ||
          (typeof value === 'string' &&
            ['1', 'true', 'enabled', 'active', 'on'].includes(
              value.trim().toLowerCase(),
            ))
        )
      },
    )
  })

export const findPaymentById = (payments: XboardRecord[], id: string) =>
  payments.find((payment) => getPaymentId(payment) === id)

export const getDefaultPaymentId = (payments: XboardRecord[]) =>
  getPaymentId(getUsablePayments(payments)[0])

const isWebUrl = (value: unknown) =>
  typeof value === 'string' && /^https?:\/\//i.test(value)

export const getCheckoutUrl = (
  checkout: XboardOrderCheckoutResult | XboardRecord | null | undefined,
) => {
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

// This accepts order/check responses only, never a gateway's checkout type.
export const getOrderState = (result: unknown) => {
  const status =
    result && typeof result === 'object' && 'status' in result
      ? result.status
      : result
  switch (String(status).toLowerCase()) {
    case '0':
    case 'pending':
    case 'unpaid':
      return 'pending'
    case '1':
    case 'processing':
      return 'processing'
    case '2':
    case 'cancelled':
    case 'canceled':
      return 'canceled'
    case '3':
    case 'paid':
    case 'completed':
      return 'completed'
    case '4':
    case 'discounted':
      return 'discounted'
    default:
      return 'unknown'
  }
}
