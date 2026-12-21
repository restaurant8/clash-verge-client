import type { XboardRecord } from './types'

const yes = (value: unknown) =>
  value === true || value === 1 || value === '1' || value === 'true'
export function messageIsMine(item: XboardRecord) {
  if (item.is_me != null) return yes(item.is_me)
  if (item.is_from_user != null) return yes(item.is_from_user)
  return !yes(item.is_admin)
}
export function ticketState(ticket: XboardRecord | undefined) {
  if (String(ticket?.status) === '1') return '已关闭'
  if (String(ticket?.reply_status) === '1') return '客服已回复'
  if (String(ticket?.reply_status) === '0') return '等待回复'
  return '处理中'
}
export function waitingForSupport(
  setting: unknown,
  detail: XboardRecord | undefined,
  messages: XboardRecord[],
) {
  if (!yes(setting)) return false
  if (detail?.last_reply_from) return detail.last_reply_from === 'user'
  const last = messages.at(-1)
  return last ? messageIsMine(last) : String(detail?.reply_status) === '0'
}
