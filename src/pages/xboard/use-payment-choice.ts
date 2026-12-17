import { useMemo, useState } from 'react'

import {
  findPaymentById,
  getDefaultPaymentId,
  getUsablePayments,
} from '@/services/xboard/order'
import type { XboardRecord } from '@/services/xboard/types'

export const PERIODS = [
  ['month_price', '月付'],
  ['quarter_price', '季付'],
  ['half_year_price', '半年'],
  ['year_price', '年付'],
  ['two_year_price', '两年'],
  ['three_year_price', '三年'],
  ['onetime_price', '一次性'],
  ['reset_price', '重置流量'],
] as const

export const periodLabel = (period: string) =>
  PERIODS.find(([key]) => key === period)?.[1]

export const usePaymentChoice = (methods?: XboardRecord[]) => {
  const [selected, setSelected] = useState('')
  const payments = useMemo(() => getUsablePayments(methods ?? []), [methods])
  // Payment methods can change when the user refreshes their account.
  const value = findPaymentById(payments, selected)
    ? selected
    : getDefaultPaymentId(payments)
  return { payments, value, select: setSelected }
}
