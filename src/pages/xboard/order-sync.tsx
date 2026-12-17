import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type PropsWithChildren,
} from 'react'

import { useXboard } from '@/providers/xboard-context'
import { openWebUrl } from '@/services/cmds'
import { createOrderTracker } from '@/services/xboard/order-tracker'

import { OrderContext } from './use-order-checkout'

// A restart only needs to trigger a fresh lookup for this session. No order
// number, checkout URL, identity or credentials are persisted here.
const key = 'xboard.pending-order-session'

const SessionOrders = ({ children }: PropsWithChildren) => {
  const context = useXboard()
  const { session, offlineMode, accountHydrated, refreshing } = context
  const auth = session?.authData ?? ''
  const loggedInAt = session?.loggedInAt
  const latestRef = useRef(context)
  useLayoutEffect(() => {
    latestRef.current = context
  }, [context])

  const tracker = useMemo(
    () =>
      createOrderTracker({
        list: () => latestRef.current.client.orders(auth),
        save: (payload) => latestRef.current.client.saveOrder(auth, payload),
        detail: (id) => latestRef.current.client.orderDetail(auth, id),
        checkout: (payload) =>
          latestRef.current.client.checkoutOrder(auth, payload),
        check: (id) => latestRef.current.client.checkOrder(auth, id),
        open: openWebUrl,
        refreshAccount: () => latestRef.current.refreshAccount(),
        refreshOrders: () => latestRef.current.loadOrders(true),
        remember: (pending) => {
          try {
            if (pending) localStorage.setItem(key, String(loggedInAt))
            else localStorage.removeItem(key)
          } catch {
            // The checkout itself must also work if storage is unavailable.
          }
        },
      }),
    [auth, loggedInAt],
  )

  useLayoutEffect(() => {
    if (!auth || offlineMode) return
    const dispose = tracker.start()
    const onFocus = () => void tracker.resume()
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      dispose()
    }
  }, [tracker, auth, offlineMode])

  const restoredRef = useRef(false)
  useEffect(() => {
    if (
      !auth ||
      !accountHydrated ||
      refreshing ||
      offlineMode ||
      restoredRef.current
    )
      return
    const timeout = window.setTimeout(() => {
      restoredRef.current = true
      if (tracker.getSnapshot().message) return
      try {
        if (localStorage.getItem(key) === String(loggedInAt))
          void tracker.restore()
      } catch {
        // Before saving a new order we always reconcile directly with XBoard.
      }
    }, 0)
    return () => window.clearTimeout(timeout)
  }, [tracker, auth, accountHydrated, refreshing, offlineMode, loggedInAt])

  return <OrderContext value={tracker}>{children}</OrderContext>
}

export const OrderSync = ({ children }: PropsWithChildren) => {
  const { session, sessionEpoch } = useXboard()
  return (
    <SessionOrders key={session ? sessionEpoch : 'guest'}>
      {children}
    </SessionOrders>
  )
}
