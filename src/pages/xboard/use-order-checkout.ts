import { createContext, use, useSyncExternalStore } from 'react'

import type { createOrderTracker } from '@/services/xboard/order-tracker'

export const OrderContext = createContext<ReturnType<
  typeof createOrderTracker
> | null>(null)

export const useOrderCheckout = () => {
  const tracker = use(OrderContext)
  if (!tracker) throw new Error('OrderSync is required')
  const state = useSyncExternalStore(tracker.subscribe, tracker.getSnapshot)
  return { tracker, state }
}
