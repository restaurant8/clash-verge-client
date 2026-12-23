import { getCurrentWindow } from '@tauri-apps/api/window'
import { useCallback, useEffect, useRef, useState } from 'react'

import { openWebUrl } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import type { XboardApiClient } from '@/services/xboard/api'
import {
  OrderRejectedError,
  checkedOrderStatus,
  checkoutHint,
  getCheckoutUrl,
  getTradeNo,
  isOpenOrder,
  orderPhase,
  orderStatus,
} from '@/services/xboard/order'
import type { XboardRecord, XboardSession } from '@/services/xboard/types'

type Action = 'pay' | 'cancel' | 'check'
type Payment = {
  busy: boolean
  action?: Action
  order?: XboardRecord
  method?: string
  message: string
  severity: 'info' | 'success' | 'warning'
}
type Task = {
  busy: boolean
  timer?: ReturnType<typeof setTimeout>
  recheck?: () => void
}
const idle: Payment = { busy: false, message: '', severity: 'info' }
const processing = '套餐正在开通，请勿重复支付。'
const unknown = '暂时查不到支付结果。如果已经付款，请稍后再查询。'

// The provider owns one checkout across routes. Only an explicit operation
// locks the buttons. A background read can be superseded by a user action.
export function usePayment(
  session: XboardSession | null,
  client: XboardApiClient,
  refresh: () => Promise<boolean>,
  loadOrders: (force?: boolean) => Promise<XboardRecord[] | undefined>,
) {
  const [payment, setPayment] = useState(idle)
  const activeRef = useRef<Task | null>(null)
  const stop = useCallback(() => {
    clearTimeout(activeRef.current?.timer)
    activeRef.current = null
  }, [])
  const clearPayment = useCallback(() => {
    stop()
    setPayment(idle)
  }, [stop])

  useEffect(() => {
    const recheck = () => {
      if (!document.hidden) activeRef.current?.recheck?.()
    }
    window.addEventListener('focus', recheck)
    document.addEventListener('visibilitychange', recheck)
    const unlisten = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) recheck()
    })
    return () => {
      stop()
      window.removeEventListener('focus', recheck)
      document.removeEventListener('visibilitychange', recheck)
      void unlisten.then((remove) => remove())
    }
  }, [stop])

  const beginPayment = useCallback(
    (existing?: XboardRecord, action?: Action, method = '') => {
      if (!session || activeRef.current?.busy) return
      stop()
      const task: Task = { busy: true }
      activeRef.current = task
      const current = () => activeRef.current === task
      const update = (next: Payment) => {
        if (!current()) return
        task.busy = next.busy
        setPayment(next)
      }
      update({
        ...idle,
        busy: true,
        order: existing,
        method,
        action,
        message: existing ? '正在核对订单状态…' : '正在处理订单，请勿重复提交',
      })
      const finish = (
        message = '',
        severity: Payment['severity'] = 'info',
        order?: XboardRecord,
      ) => {
        if (!current()) return
        stop()
        setPayment({ ...idle, message, severity, order })
      }

      // A terminal response ends the task. An empty status still belongs to
      // the task, but cannot authorize any write.
      const readOpenStatus = async (order: XboardRecord) => {
        const tradeNo = getTradeNo(order)
        const result = await client
          .checkOrder(session.authData, tradeNo)
          .catch(() => undefined)
        if (!current()) return
        const status = checkedOrderStatus(result, tradeNo)
        const phase = orderPhase(status)
        if (phase !== 'complete' && phase !== 'closed') return status
        const resolved = { ...order, status }
        task.recheck = undefined
        update({
          ...idle,
          busy: true,
          order: resolved,
          message:
            phase === 'complete'
              ? '支付已确认，正在更新账户…'
              : '正在更新订单…',
        })
        const orders = loadOrders(true).catch(() => undefined)
        if (phase === 'closed') {
          await orders
          finish(
            status === '4' ? '订单已折抵。' : '订单已取消。',
            'info',
            resolved,
          )
        } else {
          const [updated] = await Promise.all([
            refresh().catch(() => false),
            orders,
          ])
          if (!current()) return
          const message = updated
            ? '支付已确认，账户和订阅已同步'
            : '支付已确认，权益仍在同步。请稍后刷新账户，无需重复付款。'
          finish(message, updated ? 'success' : 'info', resolved)
          if (updated) showNotice.success(message)
          else showNotice.info(message)
        }
      }

      const watch = (order: XboardRecord, hint = '', firstRead = true) => {
        if (!current()) return
        let snapshot: Payment = {
          ...idle,
          order,
          method,
          message: orderStatus(order) === '1' ? processing : hint,
          severity: hint && orderStatus(order) !== '1' ? 'warning' : 'info',
        }
        update(snapshot)
        let remaining = 30
        let reading = false
        let lastFocus = 0
        const poll = async () => {
          if (!current() || reading) return
          reading = true
          clearTimeout(task.timer)
          const status = await readOpenStatus(order)
          if (status === undefined || !current()) return
          if (status === '1' && orderStatus(order) !== '1') {
            order = { ...order, status }
            snapshot = {
              ...snapshot,
              order,
              message: processing,
              severity: 'info',
            }
            update(snapshot)
            void loadOrders(true).catch(() => {})
          } else if (orderStatus(order) !== '1') {
            if (
              snapshot.message === unknown &&
              orderPhase(status) === 'payable'
            ) {
              snapshot = { ...snapshot, message: '', severity: 'info' }
            }
            const next =
              orderPhase(status) === 'payable' || snapshot.message
                ? snapshot
                : {
                    ...snapshot,
                    message: unknown,
                    severity: 'warning' as const,
                  }
            setPayment((previous) =>
              previous.message === next.message ? previous : next,
            )
          }
          reading = false
          if (--remaining > 0) task.timer = setTimeout(poll, 3000)
        }
        task.recheck = () => {
          // The webview and native window can both report the same return.
          if (Date.now() - lastFocus < 400) return
          lastFocus = Date.now()
          void poll()
        }
        if (firstRead) void poll()
        else task.timer = setTimeout(poll, 3000)
      }

      const pay = async (order: XboardRecord, paymentMethod: string) => {
        if (!current()) return
        method = paymentMethod
        let hint = ''
        try {
          const checkout = await client.checkoutOrder(session.authData, {
            trade_no: getTradeNo(order),
            ...(method ? { method } : {}),
          })
          if (!current()) return
          const url = getCheckoutUrl(checkout)
          if (!url) hint = checkoutHint(checkout)
          else if (!(await openWebUrl(url)))
            hint = '未能打开支付页，请核对订单并检查默认浏览器后再继续支付。'
        } catch (error) {
          // A failed response never authorizes an automatic retry.
          hint =
            error instanceof OrderRejectedError
              ? error.message
              : '暂时无法确认是否已发起支付，请先查询订单，避免重复付款。'
        }
        watch(order, hint)
      }

      const manage = async (order: XboardRecord, operation: Action) => {
        const status = await readOpenStatus(order)
        if (status === undefined || !current()) return
        if (status === '1' || orderStatus(order) === '1') {
          watch({ ...order, status: '1' }, '', false)
        } else if (orderPhase(status) !== 'payable') {
          watch(order, unknown, false)
        } else if (operation === 'check') {
          watch(
            order,
            '暂未收到付款。如果已经付款，请稍后再查，请勿重复支付。',
            false,
          )
        } else if (operation === 'pay') {
          await pay(order, method)
        } else {
          let hint = '取消申请已提交，正在核对结果。'
          try {
            const result = await client.cancelOrder(
              session.authData,
              getTradeNo(order),
            )
            if (result === false) hint = '订单还未取消，请稍后再查。'
          } catch {
            hint = '暂时无法确认取消结果，请稍后查询订单。'
          }
          if (!current()) return
          // An acknowledgement does not establish that cancellation succeeded.
          const after = await readOpenStatus(order)
          if (after === undefined || !current()) return
          void loadOrders(true).catch(() => {})
          watch(
            after === '1' ? { ...order, status: after } : order,
            hint,
            false,
          )
        }
      }
      return { pay, confirm: watch, finish, current, manage }
    },
    [session, client, refresh, loadOrders, stop],
  )

  const manageOrder = useCallback(
    (order: XboardRecord, action: Action, method: string) => {
      if (!getTradeNo(order) || !isOpenOrder(order)) return
      return beginPayment(order, action, method)?.manage(order, action)
    },
    [beginPayment],
  )
  return { payment, beginPayment, manageOrder, clearPayment }
}
