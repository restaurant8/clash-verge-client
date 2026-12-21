import { delayProxyByName } from 'tauri-plugin-mihomo-api'

import { referenceDelay } from '@/services/xboard/nodes'
import { debugLog } from '@/utils/debug'

const hashKey = (name: string, group: string) => `${group ?? ''}::${name}`

const DEFAULT_DELAY_DISPLAY_SCALE = 0.5
const MIN_DELAY_DISPLAY_SCALE = 0.1
const MAX_DELAY_DISPLAY_SCALE = 1

const clampDelayDisplayScale = (scale: number) =>
  Math.min(MAX_DELAY_DISPLAY_SCALE, Math.max(MIN_DELAY_DISPLAY_SCALE, scale))

export const isDelayTimeout = (delay: number, timeout: number) =>
  !Number.isFinite(delay) || delay === 0 || delay >= timeout || delay > 1e5

export async function measureDelay(
  request: () => Promise<{ delay: number }>,
  timeout: number,
) {
  for (let attempt = 0; ; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = Date.now()
    try {
      const { delay } = await Promise.race([
        request(),
        new Promise<{ delay: number }>((resolve) => {
          timer = setTimeout(() => resolve({ delay: 0 }), timeout)
        }),
      ])
      if (attempt === 0 && isDelayTimeout(delay, timeout)) continue
      return { delay, elapsed: Date.now() - start }
    } catch (error) {
      if (attempt > 0 || !/timeout|timed out|超时/i.test(String(error)))
        throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

type DelayTarget = string | Pick<IProxyItem, 'name' | 'now'> | null

// List labels and manual sorting use the same number. Routing and timeouts use raw ms.
export const createDelayDisplay = (scale = DEFAULT_DELAY_DISPLAY_SCALE) => {
  const displayScale = Number.isFinite(scale)
    ? clampDelayDisplayScale(scale)
    : DEFAULT_DELAY_DISPLAY_SCALE

  function value(delay: number, target?: DelayTarget) {
    const name =
      typeof target === 'string' ? target : target?.now || target?.name || ''
    return referenceDelay(name, delay * displayScale)
  }

  function sortByDelay<T>(
    items: readonly T[],
    timeout: number,
    readDelay: (item: T) => number,
    target: (item: T) => DelayTarget,
  ) {
    // Compute the region and the rounded value once per row, never inside the comparator.
    const ranked: { item: T; shown: number; raw: number }[] = []
    const unavailable: T[] = []
    for (const item of items) {
      const raw = readDelay(item)
      if (raw < 0 || isDelayTimeout(raw, timeout)) unavailable.push(item)
      else ranked.push({ item, shown: value(raw, target(item)), raw })
    }
    ranked.sort((a, b) => a.shown - b.shown || a.raw - b.raw)
    return ranked.map(({ item }) => item).concat(unavailable)
  }

  function label(
    delay: number,
    timeout: number,
    compact: boolean,
    target?: DelayTarget,
  ) {
    if (delay === -2) return compact ? 'testing' : '测速中'
    if (delay < 0) return compact ? '-' : '未测速'
    if (isDelayTimeout(delay, timeout)) return compact ? 'Timeout' : '超时'
    return String(value(delay, target))
  }

  return {
    sortByDelay,
    formatDelay: (delay: number, timeout = 10000, target?: DelayTarget) =>
      label(delay, timeout, true, target),
    latencyLabel: (delay: number, timeout = 10000, target?: DelayTarget) =>
      label(delay, timeout, false, target),
  }
}

export type DelaySorter = ReturnType<typeof createDelayDisplay>['sortByDelay']

export interface DelayUpdate {
  delay: number
  elapsed?: number
  updatedAt: number
}

const CACHE_TTL = 30 * 60 * 1000

class DelayManager {
  private cache = new Map<string, DelayUpdate>()
  private urlMap = new Map<string, string>()

  // 每个节点的监听
  private listenerMap = new Map<string, (update: DelayUpdate) => void>()

  // 每个分组的监听
  private groupListenerMap = new Map<string, () => void>()

  private pendingItemUpdates = new Map<string, DelayUpdate[]>()
  private pendingGroupUpdates = new Set<string>()
  private itemFlushScheduled = false
  private groupFlushScheduled = false

  private scheduleOnNextFrame(run: () => void): void {
    if (typeof window !== 'undefined') {
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(run)
        return
      }
      if (typeof window.setTimeout === 'function') {
        window.setTimeout(run, 0)
        return
      }
    }

    Promise.resolve().then(run)
  }

  private scheduleItemFlush() {
    if (this.itemFlushScheduled) return
    this.itemFlushScheduled = true

    this.scheduleOnNextFrame(() => {
      this.itemFlushScheduled = false
      const updates = this.pendingItemUpdates
      this.pendingItemUpdates = new Map()

      updates.forEach((queue, key) => {
        const listener = this.listenerMap.get(key)
        if (!listener) return

        queue.forEach((update) => {
          try {
            listener(update)
          } catch (error) {
            console.error(
              `[DelayManager] 通知节点延迟监听器失败: ${key}`,
              error,
            )
          }
        })
      })
    })
  }

  private scheduleGroupFlush() {
    if (this.groupFlushScheduled) return
    this.groupFlushScheduled = true

    this.scheduleOnNextFrame(() => {
      this.groupFlushScheduled = false
      const groups = this.pendingGroupUpdates
      this.pendingGroupUpdates = new Set()

      groups.forEach((group) => {
        const listener = this.groupListenerMap.get(group)
        if (!listener) return
        try {
          listener()
        } catch (error) {
          console.error(
            `[DelayManager] 通知分组延迟监听器失败: ${group}`,
            error,
          )
        }
      })
    })
  }

  private queueGroupNotification(group: string) {
    this.pendingGroupUpdates.add(group)
    this.scheduleGroupFlush()
  }

  setUrl(group: string, url: string) {
    debugLog(`[DelayManager] 设置测试URL，组: ${group}, URL: ${url}`)
    this.urlMap.set(group, url)
  }

  getUrl(group: string) {
    const url = this.urlMap.get(group)
    debugLog(
      `[DelayManager] 获取测试URL，组: ${group}, URL: ${url || '未设置'}`,
    )
    // 如果未设置URL，返回默认URL
    return url || 'http://cp.cloudflare.com/generate_204'
  }

  setListener(
    name: string,
    group: string,
    listener: (update: DelayUpdate) => void,
  ) {
    const key = hashKey(name, group)
    this.listenerMap.set(key, listener)
  }

  removeListener(name: string, group: string) {
    const key = hashKey(name, group)
    this.listenerMap.delete(key)
  }

  setGroupListener(group: string, listener: () => void) {
    this.groupListenerMap.set(group, listener)
  }

  removeGroupListener(group: string) {
    this.groupListenerMap.delete(group)
  }

  setDelay(
    name: string,
    group: string,
    delay: number,
    meta?: { elapsed?: number },
  ): DelayUpdate {
    const key = hashKey(name, group)
    debugLog(
      `[DelayManager] 设置延迟，代理: ${name}, 组: ${group}, 延迟: ${delay}`,
    )
    const update: DelayUpdate = {
      delay,
      elapsed: meta?.elapsed,
      updatedAt: Date.now(),
    }

    this.cache.set(key, update)

    const queue = this.pendingItemUpdates.get(key)
    if (queue) {
      queue.push(update)
    } else {
      this.pendingItemUpdates.set(key, [update])
    }
    this.scheduleItemFlush()

    return update
  }

  getDelayUpdate(name: string, group: string) {
    const key = hashKey(name, group)
    const entry = this.cache.get(key)
    if (!entry) return undefined

    if (Date.now() - entry.updatedAt > CACHE_TTL) {
      this.cache.delete(key)
      return undefined
    }

    return { ...entry }
  }

  getDelay(name: string, group: string) {
    const update = this.getDelayUpdate(name, group)
    return update ? update.delay : -1
  }

  // Both views read the same sample, including nodes supplied by a provider.
  // A later core health check supersedes a manual result before its cache TTL.
  getProxyDelayState(proxy: IProxyItem, group: string): DelayUpdate {
    const cached = this.getDelayUpdate(proxy.name, group)
    const latest = proxy.history?.at(-1)
    if (!latest) return cached ?? { delay: -1, updatedAt: 0 }

    const updatedAt = Date.parse(latest.time) || 0
    if (cached && (cached.delay === -2 || cached.updatedAt >= updatedAt))
      return cached

    return { delay: latest.delay || 1e6, updatedAt }
  }

  getDelayFix(proxy: IProxyItem, group: string) {
    return this.getProxyDelayState(proxy, group).delay
  }

  async checkDelay(
    name: string,
    group: string,
    timeout: number,
  ): Promise<DelayUpdate> {
    debugLog(
      `[DelayManager] 开始测试延迟，代理: ${name}, 组: ${group}, 超时: ${timeout}ms`,
    )

    // 先将状态设置为测试中
    this.setDelay(name, group, -2)

    const startTime = Date.now()

    try {
      const url = this.getUrl(group)
      debugLog(`[DelayManager] 调用API测试延迟，代理: ${name}, URL: ${url}`)

      const { delay, elapsed } = await measureDelay(
        () => delayProxyByName(name, url, timeout),
        timeout,
      )
      const remaining = 500 - (Date.now() - startTime)
      if (remaining > 0)
        await new Promise((resolve) => setTimeout(resolve, remaining))

      debugLog(`[DelayManager] 延迟测试完成，代理: ${name}, 结果: ${delay}ms`)

      return this.setDelay(name, group, delay, { elapsed })
    } catch (error) {
      // 确保至少显示500ms的加载动画
      await new Promise((resolve) => setTimeout(resolve, 500))
      console.error(`[DelayManager] 延迟测试出错，代理: ${name}`, error)
      const delay = 1e6 // error
      const elapsed = Date.now() - startTime

      return this.setDelay(name, group, delay, { elapsed })
    } finally {
      if (this.groupListenerMap.has(group)) this.queueGroupNotification(group)
    }
  }

  async checkListDelay(
    nameList: string[],
    group: string,
    timeout: number,
    concurrency = 36,
  ) {
    debugLog(
      `[DelayManager] 批量测试延迟开始，组: ${group}, 数量: ${nameList.length}, 并发数: ${concurrency}`,
    )
    const names = nameList.filter(Boolean)
    // 设置正在延迟测试中
    names.forEach((name) => this.setDelay(name, group, -2))

    let index = 0
    const startTime = Date.now()

    const help = async (): Promise<void> => {
      const currName = names[index++]
      if (!currName) return

      try {
        // 确保API调用前状态为测试中
        this.setDelay(currName, group, -2)

        // 添加一些随机延迟，避免所有请求同时发出和返回
        if (index > 1) {
          // 第一个不延迟，保持响应性
          await new Promise((resolve) =>
            setTimeout(resolve, Math.random() * 200),
          )
        }

        await this.checkDelay(currName, group, timeout)
      } catch (error) {
        console.error(
          `[DelayManager] 批量测试单个代理出错，代理: ${currName}`,
          error,
        )
        // 设置为错误状态
        this.setDelay(currName, group, 1e6)
      }

      return help()
    }

    // 限制并发数，避免发送太多请求
    const actualConcurrency = Math.min(concurrency, names.length, 10)
    debugLog(`[DelayManager] 实际并发数: ${actualConcurrency}`)

    const promiseList: Promise<void>[] = []
    for (let i = 0; i < actualConcurrency; i++) {
      promiseList.push(help())
    }

    await Promise.all(promiseList)
    const totalTime = Date.now() - startTime
    debugLog(
      `[DelayManager] 批量测试延迟完成，组: ${group}, 总耗时: ${totalTime}ms`,
    )
  }

  formatDelayColor(delay: number, timeout = 10000) {
    if (delay < 0) return ''
    if (isDelayTimeout(delay, timeout)) return 'error.main'
    return 'success.main'
  }
}

export default new DelayManager()
