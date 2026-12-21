type Subscription = {
  plan_id?: unknown
  plan?: { name?: string } | null
  transfer_enable?: unknown
  expired_at?: unknown
  u?: unknown
  d?: unknown
}

export function accountState(
  info: Subscription | undefined,
  count: number,
  now = Date.now(),
) {
  if (!info) return 'unknown'
  const expires = Number(info.expired_at)
  if (expires > 0 && (expires < 1e10 ? expires * 1000 : expires) <= now)
    return 'expired'
  const total = Number(info.transfer_enable)
  if (total > 0 && Number(info.u ?? 0) + Number(info.d ?? 0) >= total)
    return 'exhausted'
  if (count > 0) return 'available'
  if (info.plan_id === null && !info.plan && !total && !expires)
    return 'no-plan'
  return 'no-nodes'
}

export const accountMessages = {
  unknown: '暂时无法获取套餐信息，请稍后重试',
  expired: '套餐已到期，续费后即可继续使用',
  exhausted: '本期流量已用完，请查看套餐或等待流量重置',
  'no-plan': '当前账户还没有开通套餐',
  'no-nodes': '暂时没有可用节点，请尝试更新节点或联系客服',
  available: '',
}

export function serverList(payload: unknown): Record<string, unknown>[] {
  const value = payload as {
    data?: unknown
    items?: unknown
    list?: unknown
  } | null
  const list = [payload, value?.data, value?.items, value?.list].find(
    Array.isArray,
  )
  if (
    !list ||
    list.some(
      (item) => !item || typeof item !== 'object' || Array.isArray(item),
    )
  ) {
    throw new Error('节点列表格式异常，请重新同步')
  }
  return list
}
