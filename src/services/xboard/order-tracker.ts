import { getCheckoutUrl, getOrderState, getTradeNo, orderAmount } from './order'
import type { XboardRecord } from './types'

type Services = {
  list: () => Promise<XboardRecord[] | XboardRecord>
  save: (payload: XboardRecord) => Promise<unknown>
  detail: (tradeNo: string) => Promise<XboardRecord>
  checkout: (payload: XboardRecord) => Promise<XboardRecord>
  check: (tradeNo: string) => Promise<unknown>
  open: (url: string) => Promise<boolean>
  refreshAccount: () => Promise<boolean>
  refreshOrders: () => Promise<void>
  remember: (pending: boolean) => void
}

type Snapshot = {
  tradeNo: string
  busy: boolean
  message: string
  severity: 'info' | 'warning' | 'error' | 'success'
  retry: 'check' | 'sync' | 'list' | null
}

const initial: Snapshot = {
  tradeNo: '',
  busy: false,
  message: '',
  severity: 'info',
  retry: null,
}

// The panel allows a single unfinished order. Always use a fresh list before
// saving, including after restart. A failed or malformed read is not an empty list.
const findOrder = (result: XboardRecord[] | XboardRecord, tracked: string) => {
  const rows: XboardRecord[] = Array.isArray(result)
    ? result
    : (result?.data ?? result?.items ?? result?.list)
  if (!Array.isArray(rows)) throw new Error('订单列表不可用')
  if (tracked) {
    const existing = rows.find((row) => getTradeNo(row) === tracked)
    // Even if the list reports completion after a spell offline, confirm
    // through order/check so the subscription is refreshed exactly once.
    if (existing) return existing
  }
  return rows.find((order) => {
    const state = getOrderState(order?.status ?? order?.order_status)
    if (state === 'unknown' && order?.status !== 'success')
      throw new Error('订单状态未知')
    return state === 'pending' || state === 'processing'
  })
}

// Owned by one authenticated session. Reads can be retried automatically,
// whereas every new checkout must be initiated explicitly by the user.
export const createOrderTracker = (api: Services) => {
  const listeners = new Set<() => void>()
  let state = initial
  let active = false
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let remaining = 0
  let failures = 0
  let processing = false
  let pendingMessage = ''

  const update = (patch: Partial<Snapshot>) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  type Current = () => boolean
  const run = async (task: (current: Current) => Promise<void>) => {
    if (!active || state.busy) return
    const token = ++generation
    const current = () => active && token === generation
    clearTimeout(timer)
    update({ busy: true })
    try {
      await task(current)
    } finally {
      if (current()) update({ busy: false })
    }
  }

  const sync = async (current: Current) => {
    update({
      message: '订单已完成，正在同步账户和订阅…',
      severity: 'info',
      retry: 'sync',
    })
    const [account, orders] = await Promise.allSettled([
      api.refreshAccount(),
      api.refreshOrders(),
    ])
    if (!current()) return
    if (account.status === 'rejected' || !account.value) {
      update({
        message: '订单已完成，账户或订阅同步失败。请重试同步，无需再次付款。',
        severity: 'warning',
      })
      return
    }
    api.remember(false)
    update(
      orders.status === 'rejected'
        ? {
            message: '订单已完成，订阅已同步。订单列表刷新失败，请手动刷新。',
            retry: null,
          }
        : {
            message: '订单已完成，账户和订阅已同步。',
            severity: 'success',
            retry: null,
          },
    )
  }

  const watch = (tradeNo: string, message = '') => {
    remaining = 30
    failures = 0
    processing = false
    pendingMessage = message
    api.remember(true)
    update({
      tradeNo,
      message: '正在核对订单状态…',
      severity: 'info',
      retry: 'check',
    })
  }

  const check = async (current: Current, beforePayment = false) => {
    const result = await api.check(state.tradeNo).catch(() => undefined)
    if (!current()) return false
    const status = getOrderState(result)
    if (status === 'completed') {
      await sync(current)
      return false
    }
    if (status === 'canceled' || status === 'discounted') {
      api.remember(false)
      update({
        message: status === 'canceled' ? '订单已取消。' : '订单已折抵。',
        severity: 'info',
        retry: null,
      })
      await api.refreshOrders().catch(() => {})
      return false
    }
    if (beforePayment && status === 'pending') return true
    if (!processing && status === 'processing') {
      processing = true
      void api.refreshOrders().catch(() => {})
    }
    failures = status === 'unknown' ? failures + 1 : 0
    const again = --remaining > 0 && failures < 3
    update({
      severity: 'info',
      retry: failures >= 3 ? 'list' : 'check',
      message: processing
        ? '订单正在开通，请勿重复支付。'
        : !again
          ? '暂未确认支付结果，请稍后查询状态。若已扣款，请勿重复支付。'
          : status === 'unknown'
            ? '暂时无法核对状态，正在重试。请勿重复支付。'
            : pendingMessage || '订单仍待支付，若已扣款请勿重复支付。',
    })
    if (again)
      timer = setTimeout(
        () =>
          void run(async (valid) => {
            await check(valid)
          }),
        3000,
      )
    return false
  }

  const pay = async (current: Current, tradeNo: string, method: string) => {
    update({ message: '正在提交结算…' })
    try {
      const result = await api.checkout({
        trade_no: tradeNo,
        ...(method ? { method } : {}),
      })
      if (!current()) return
      const url = getCheckoutUrl(result)
      if (result?.data === false) {
        pendingMessage = '结算未成功，订单仍待支付。请核对付款记录后再继续。'
      } else if (url) {
        const opened = await api.open(url).catch(() => false)
        if (!current()) return
        pendingMessage = opened
          ? '请在支付页完成付款，客户端将自动确认结果。'
          : '未能打开支付页，请在订单页核对状态后再继续。'
      }
    } catch {
      if (!current()) return
      pendingMessage = '未收到结算结果，正在查单。若已扣款，请勿重复支付。'
    }
    await check(current)
  }

  const reconcile = async (current: Current, beforeSave = false) => {
    try {
      const found = findOrder(await api.list(), state.tradeNo)
      if (!current()) return false
      if (found) {
        const tradeNo = getTradeNo(found)
        if (!tradeNo) throw new Error('订单号缺失')
        watch(tradeNo, '发现未完成订单，请到订单页查看或继续支付。')
        void api.refreshOrders().catch(() => {})
        await check(current)
        return false
      }
      if (!beforeSave) {
        api.remember(false)
        update({
          ...initial,
          busy: true,
          message: '暂未查到待处理订单，请核对订单记录。',
        })
        void api.refreshOrders().catch(() => {})
      }
      return true
    } catch {
      if (current())
        update({
          message: '暂时无法查询已有订单，请先重新查单，避免重复下单。',
          severity: 'error',
          retry: 'list',
        })
      return false
    }
  }

  const retry = () =>
    run(async (current) => {
      if (state.retry === 'sync') return sync(current)
      if (state.retry === 'list') {
        await reconcile(current)
        return
      }
      if (state.retry === 'check') {
        remaining = 30
        await check(current)
      }
    })

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => state,
    active: () => active,
    start: () => {
      active = true
      return () => {
        active = false
        generation++
        clearTimeout(timer)
        state = initial
      }
    },
    retry,
    resume: () => {
      if (state.retry === 'check' || state.retry === 'list') return retry()
    },
    restore: () =>
      run(async (current) => {
        await reconcile(current)
      }),
    purchase: (payload: XboardRecord, method: string) =>
      run(async (current) => {
        if (state.retry === 'sync') return sync(current)
        if (state.retry === 'check') {
          await check(current)
          return
        }
        update({ ...initial, busy: true, message: '正在核对已有订单…' })
        if (!(await reconcile(current, true)) || !current()) return
        update({ message: '正在创建订单…' })
        api.remember(true)
        let tradeNo: string
        try {
          tradeNo = getTradeNo(await api.save(payload))
          if (!tradeNo) throw new Error('未收到订单号')
        } catch (error) {
          if (!current()) return
          update({ message: '未收到订单号，正在查单…' })
          if ((await reconcile(current)) && current()) {
            const reason =
              error instanceof Error ? error.message : '未收到订单号'
            update({
              message: `${reason}。暂未查到待处理订单，请先核对订单记录。`,
              severity: 'error',
            })
          }
          return
        }
        if (!current()) return
        watch(tradeNo)
        void api.refreshOrders().catch(() => {})
        const detail = await api.detail(tradeNo).catch(() => undefined)
        if (!current()) return
        const amount = orderAmount(
          detail?.total_amount ?? detail?.data?.total_amount,
        )
        const detailNo = getTradeNo(detail)
        const detailStatus = detail?.status ?? detail?.data?.status
        if (detailStatus != null && getOrderState(detailStatus) !== 'pending') {
          await check(current)
          return
        }
        if (amount === undefined || (detailNo && detailNo !== tradeNo)) {
          pendingMessage =
            '订单已创建，暂未确认应付金额，请到订单页核对后继续。'
        } else if (amount > 0 && !method) {
          pendingMessage =
            '订单已创建，仍需付款。请在订单页选择支付方式后继续。'
        } else {
          await pay(current, tradeNo, amount === 0 ? '' : method)
          return
        }
        await check(current)
      }),
    continuePayment: (tradeNo: string, method: string) =>
      run(async (current) => {
        if (state.retry === 'sync') return sync(current)
        if (state.retry === 'check' && state.tradeNo !== tradeNo) {
          await check(current)
          return
        }
        watch(tradeNo)
        if ((await check(current, true)) && current())
          await pay(current, tradeNo, method)
      }),
    canceled: (tradeNo: string) => {
      if (!active || state.tradeNo !== tradeNo || state.retry !== 'check')
        return
      clearTimeout(timer)
      generation++
      api.remember(false)
      update(initial)
    },
  }
}
