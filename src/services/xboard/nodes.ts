// A native read can stay pending while the local service starts. Bound the
// wait and ignore its late result, so a retry can always get a new snapshot.
export class CoreReadTimeout extends Error {}
export async function readCore<T>(
  request: Promise<T>,
  timeout = 8000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new CoreReadTimeout('本地服务响应超时')),
          timeout,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// The bands are presentation preferences, not measured geography. Keep them
// next to the region matcher so filters and indicators classify nodes alike.
type Region = [name: string, pattern: RegExp, min: number, max: number]
const regions: Region[] = [
  ['香港', /🇭🇰|香港|港岛|港島|hong[ -]?kong|\bhkg?(?=\d|\b|_)/i, 30, 79],
  ['澳门', /🇲🇴|澳门|澳門|maca[ou]|\bmo(?=\d|\b|_)/i, 32, 82],
  ['台湾', /🇹🇼|台湾|台灣|台北|taiwan|taipei|\btw(?=\d|\b|_)/i, 38, 92],
  [
    '日本',
    /🇯🇵|日本|东京|東京|大阪|japan|tokyo|osaka|\bjpn?(?=\d|\b|_)/i,
    45,
    106,
  ],
  ['韩国', /🇰🇷|韩国|韓國|首尔|首爾|korea|seoul|\bkr(?=\d|\b|_)/i, 44, 104],
  ['新加坡', /🇸🇬|新加坡|狮城|獅城|singapore|\bsgp?(?=\d|\b|_)/i, 52, 115],
  [
    '马来西亚',
    /🇲🇾|马来西亚|馬來西亞|吉隆坡|malaysia|\bmy(?=\d|\b|_)/i,
    56,
    121,
  ],
  ['泰国', /🇹🇭|泰国|泰國|曼谷|thailand|bangkok|\bth(?=\d|\b|_)/i, 55, 120],
  ['越南', /🇻🇳|越南|河内|vietnam|\bvn(?=\d|\b|_)/i, 48, 112],
  ['菲律宾', /🇵🇭|菲律宾|菲律賓|马尼拉|philippines|\bph(?=\d|\b|_)/i, 53, 117],
  ['印尼', /🇮🇩|印尼|印度尼西亚|印度尼西亞|雅加达|indonesia/i, 60, 126],
  ['印度', /🇮🇳|印度|india\b|孟买|mumbai/i, 68, 141],
  ['俄罗斯', /🇷🇺|俄罗斯|俄羅斯|莫斯科|russia|moscow|\bru(?=\d|\b|_)/i, 78, 156],
  ['土耳其', /🇹🇷|土耳其|伊斯坦布尔|turkey|istanbul|\btr(?=\d|\b|_)/i, 90, 172],
  ['阿联酋', /🇦🇪|阿联酋|迪拜|杜拜|dubai|\buae\b/i, 81, 157],
  [
    '美国',
    /🇺🇸|美国|美國|洛杉矶|圣何塞|西雅图|纽约|united states|los angeles|seattle|\busa?(?=\d|\b|_)/i,
    98,
    178,
  ],
  ['加拿大', /🇨🇦|加拿大|温哥华|canada|vancouver|\bca(?=\d|\b|_)/i, 100, 180],
  ['英国', /🇬🇧|英国|英國|伦敦|倫敦|london|\b(uk|gb)(?=\d|\b|_)/i, 111, 191],
  [
    '德国',
    /🇩🇪|德国|德國|法兰克福|germany|frankfurt|\bde(?=\d|\b|_)/i,
    108,
    188,
  ],
  ['法国', /🇫🇷|法国|法國|巴黎|france|paris|\bfr(?=\d|\b|_)/i, 110, 190],
  [
    '荷兰',
    /🇳🇱|荷兰|荷蘭|阿姆斯特丹|netherlands|amsterdam|\bnl(?=\d|\b|_)/i,
    109,
    189,
  ],
  [
    '澳大利亚',
    /🇦🇺|澳大利亚|澳洲|悉尼|australia|sydney|\bau(?=\d|\b|_)/i,
    86,
    166,
  ],
  ['巴西', /🇧🇷|巴西|圣保罗|brazil|\bbr(?=\d|\b|_)/i, 132, 199],
  ['新西兰', /🇳🇿|新西兰|紐西蘭|new zealand|\bnz(?=\d|\b|_)/i, 94, 176],
  [
    '中国大陆',
    /🇨🇳|中国大陆|中国内地|北京|上海|广州|深圳|\bcn(?=\d|\b|_)/i,
    30,
    75,
  ],
  [
    '亚洲',
    /亚洲|亞洲|\basia\b|🇰🇭|🇱🇦|🇲🇲|🇳🇵|🇧🇩|柬埔寨|老挝|缅甸|尼泊尔|孟加拉/i,
    55,
    127,
  ],
  [
    '欧洲',
    /欧洲|歐洲|\beurope\b|🇪🇸|🇮🇹|🇸🇪|🇨🇭|🇫🇮|🇵🇱|西班牙|意大利|瑞典|瑞士|芬兰|波兰/i,
    109,
    191,
  ],
  ['南美', /南美|🇦🇷|🇨🇱|阿根廷|智利/, 132, 199],
  ['非洲', /非洲|🇿🇦|🇳🇬|南非|尼日利亚|africa/i, 126, 199],
]

// For a relay label such as “香港 → 日本”, prefer the final exit.
export const exitLabel = (name: string) =>
  name.split(/(?:→|->|=>|➜)/).at(-1) ?? name

const matchRegion = (name: string) => {
  const exit = exitLabel(name)
  return regions.find(([, pattern]) => pattern.test(exit))
}

export const regionOf = (name: string) => matchRegion(name)?.[0] ?? '其他'

export function referenceDelay(name: string, scaledDelay: number) {
  const region = name ? matchRegion(name) : undefined
  const low = region?.[2] ?? 30
  const high = region?.[3] ?? 199
  // Smoothly approach the upper end without clipping all slower nodes to it.
  const weight = scaledDelay / (scaledDelay + 400)
  return Math.round(low + (high - low) * weight)
}

export const isStrategy = (type: string) =>
  /^(selector|urltest|fallback|loadbalance|relay)$/i.test(type)
export const isAutomatic = (type: string) => /^(urltest|fallback)$/i.test(type)
export const isSelectable = (node: { type: string; name: string }) =>
  !/^(direct|reject|rejectdrop|pass|compatible)$/i.test(
    node.type?.replace(/[-_ ]/g, ''),
  ) && !['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'].includes(node.name)

export function isHighRate(name = '') {
  if (!/[高xX×ｘＸ]/.test(name)) return false
  if (/高\s*倍\s*率/.test(name)) return true
  const rates = name
    .normalize('NFKC')
    .matchAll(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*[x×](?![a-z\d])/gi)
  for (const [, value] of rates) if (Number(value) > 5) return true
  return false
}

export const isAutoExit = (node: Pick<IProxyItem, 'name' | 'type' | 'all'>) =>
  !!node.type &&
  node.type !== 'unknown' &&
  !node.all &&
  !isStrategy(node.type) &&
  isSelectable(node) &&
  !/剩余流量|流量剩余|流量重置|下次重置|到期时间|过期时间|套餐到期|官网|官方网站|联系客服/.test(
    node.name,
  )

type Candidate = {
  delay: number
  node: Pick<IProxyItem, 'type' | 'name' | 'all'>
}

// Wait for ordinary exits before spending extra traffic, even when a costly
// exit was the first to return a sample. Manual selections bypass this ranking.
export function autoCandidate<T extends Candidate>(
  rows: T[],
  timeout: number,
  current?: string,
  ordered = false,
) {
  let best: T | undefined
  let rank = Infinity
  for (const row of rows) {
    const { node, delay } = row
    const pending = delay === -1 || delay === -2
    if (!pending && !(delay > 0 && delay < timeout)) continue
    if (!isAutoExit(node)) continue
    const next = (isHighRate(node.name) ? 2 : 0) + Number(pending)
    if (
      next < rank ||
      (next === rank &&
        best &&
        !ordered &&
        (pending ? node.name === current : delay < best.delay))
    ) {
      best = row
      rank = next
    }
  }
  return best
}

export function bestAvailable<T extends Candidate>(rows: T[], timeout: number) {
  const best = autoCandidate(rows, timeout)
  return best && best.delay > 0 ? best : undefined
}

// GLOBAL can point to a selector that points to a URLTest or Fallback group.
// Never move a selector away from an explicitly chosen exit.
export function activeAutomaticGroup(
  root: IProxyGroupItem | undefined,
  groups: IProxyGroupItem[],
) {
  const seen = new Set<string>()
  let group = root
  while (group?.now && !seen.has(group.name)) {
    if (isAutomatic(group.type)) return group
    if (group.type !== 'Selector') return
    seen.add(group.name)
    const next = group.now
    group = groups.find((item) => item.name === next)
  }
}

// Keep the parent on its automatic strategy. An empty target releases only
// our own temporary override when the ordinary exits are all down.
export function automaticTarget(
  group: IProxyGroupItem,
  owned: string | undefined,
  getDelay: (node: IProxyItem, group: string) => number,
  timeout: number,
  hasHighRate = group.all.some((node) => isHighRate(node.name)),
) {
  if (
    !isAutomatic(group.type) ||
    !group.now ||
    (group.fixed && group.fixed !== owned)
  )
    return
  const pinned = !!group.fixed && group.fixed === owned
  if (!hasHighRate) return pinned ? '' : undefined
  if (!pinned && !isHighRate(group.now)) return
  const rows = group.all.map((node) => ({
    node,
    delay: getDelay(node, group.name),
  }))
  const best = autoCandidate(
    rows,
    timeout,
    group.now,
    group.type.toLowerCase() === 'fallback',
  )
  if (!best || isHighRate(best.node.name)) return pinned ? '' : undefined
  if (best.node.name !== group.fixed) return best.node.name
}

export async function indexNodes(
  group: IProxyGroupItem,
  getDelay: (node: IProxyItem, group: string) => number,
  signal: AbortSignal,
  accept: (node: IProxyItem) => boolean = isSelectable,
) {
  const result: { node: IProxyItem; region: string; delay: number }[] = []
  // Give navigation a frame before doing region recognition. Check elapsed
  // time, not device speed, to keep slow machines interactive too.
  let start = performance.now()
  for (let i = 0; i < group.all.length; i++) {
    if (
      i % 128 === 0 &&
      ((i === 0 && group.all.length > 512) || performance.now() - start >= 5)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      start = performance.now()
    }
    if (signal.aborted) return
    const node = group.all[i]
    if (accept(node))
      result.push({
        node,
        region: isStrategy(node.type) ? '策略' : regionOf(node.name),
        delay: getDelay(node, group.name),
      })
  }
  return result
}
