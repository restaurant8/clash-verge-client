import { useCallback, useEffect, useRef } from 'react'

import { useXboard } from '@/providers/xboard-context'
import { openWebUrl } from '@/services/cmds'
import { getCheckoutUrl, getOrderState } from '@/services/xboard/order'

type Severity = 'info' | 'success' | 'error'

// Checkout can return a redirect or a payment plugin's response. Only the
// order/check endpoint reports whether the panel actually fulfilled the order.
export const useOrderCheckout = (
  setMessage: (message: string) => void,
  setMessageType: (severity: Severity) => void,
) => {
  const { session, client, refreshAccount, loadOrders } = useXboard()
  const authData = session?.authData
  const generationRef = useRef(0)
  const timerRef = useRef<number | undefined>(undefined)
  const stop = useCallback(() => {
    generationRef.current++
    window.clearTimeout(timerRef.current)
  }, [])

  useEffect(() => stop, [stop, authData])

  const begin = () => {
    stop()
    const attempt = generationRef.current
    const stale = () => generationRef.current !== attempt

    return async (tradeNo: string, method: string) => {
      if (!authData || stale()) return
      const checkout = await client.checkoutOrder(authData, {
        trade_no: tradeNo,
        ...(method ? { method } : {}),
      })
      if (stale()) return
      const url = getCheckoutUrl(checkout)
      const rejected = checkout?.data === false
      if (url && !rejected && !(await openWebUrl(url))) {
        if (!stale()) {
          setMessageType('error')
          setMessage('未能打开支付页，请在订单页查看状态或继续支付。')
        }
        return
      }

      let remaining = 30
      let failures = 0
      let processing = false
      const check = async () => {
        if (stale()) return
        remaining--
        let state
        try {
          state = getOrderState(await client.checkOrder(authData, tradeNo))
          failures = 0
        } catch {
          if (stale()) return
          failures++
          state = 'unknown'
        }
        if (stale()) return

        if (
          state === 'completed' ||
          state === 'canceled' ||
          state === 'discounted'
        ) {
          const complete = state === 'completed'
          setMessageType(complete ? 'success' : 'info')
          setMessage(
            complete
              ? '支付已确认，订单已完成。'
              : state === 'canceled'
                ? '订单已取消。'
                : '订单已折抵。',
          )
          const results = await Promise.allSettled([
            loadOrders(true),
            ...(complete ? [refreshAccount()] : []),
          ])
          if (
            !stale() &&
            results.some((result) => result.status === 'rejected')
          ) {
            setMessageType('info')
            setMessage('订单状态已更新，部分信息刷新失败，请稍后手动刷新。')
          }
          return
        }
        if (!processing && state === 'processing') {
          processing = true
          // Remove the pay action while provisioning. Keep checking even if
          // this nonessential list refresh fails.
          void loadOrders(true).catch(() => {})
        }
        if (!processing && rejected && state === 'pending') {
          setMessageType('error')
          setMessage('支付未成功，订单仍待支付。请在订单页查看。')
          return
        }
        setMessageType('info')
        if (!remaining || failures >= 3) {
          setMessage(
            processing
              ? '订单仍在开通中，请稍后刷新订单，无需重复支付。'
              : '暂未确认支付结果，请稍后刷新订单。若已扣款，请勿重复支付。',
          )
          return
        }
        setMessage(
          processing
            ? '支付已受理，正在开通，请勿重复支付。'
            : state === 'pending' && url
              ? '请在支付页完成付款，客户端将自动确认结果。'
              : '正在向服务器确认订单状态…',
        )
        timerRef.current = window.setTimeout(() => void check(), 3000)
      }
      await check()
    }
  }
  return { begin, stop }
}
