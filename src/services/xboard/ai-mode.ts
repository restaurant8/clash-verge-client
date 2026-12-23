import {
  autoCandidate,
  exitLabel,
  indexNodes,
  isAutoExit,
  regionOf,
} from '@/services/xboard/nodes'

// Keep the public setting independent of translated node names. Only specific
// exits are eligible. A continent, an unknown label or a group isn't an exit.
export const DEFAULT_AI_EXCLUSIONS = 'CN,HK,MO,RU'

export type AiSelection = { group: string; node: string }

// Selection changes share one queue. Restore each group in order and keep
// going if a node has disappeared or one switch fails.
export async function restoreAiSelections(
  selections: AiSelection[],
  restore: (selection: AiSelection) => Promise<boolean>,
) {
  let failed = 0
  for (const selection of selections) {
    try {
      if (!(await restore(selection))) failed++
    } catch {
      failed++
    }
  }
  return failed
}

const codes = new Map<string, string>([
  ['中国大陆', 'CN'],
  ['香港', 'HK'],
  ['澳门', 'MO'],
  ['台湾', 'TW'],
  ['日本', 'JP'],
  ['韩国', 'KR'],
  ['新加坡', 'SG'],
  ['马来西亚', 'MY'],
  ['泰国', 'TH'],
  ['越南', 'VN'],
  ['菲律宾', 'PH'],
  ['印尼', 'ID'],
  ['印度', 'IN'],
  ['俄罗斯', 'RU'],
  ['土耳其', 'TR'],
  ['阿联酋', 'AE'],
  ['美国', 'US'],
  ['加拿大', 'CA'],
  ['英国', 'GB'],
  ['德国', 'DE'],
  ['法国', 'FR'],
  ['荷兰', 'NL'],
  ['澳大利亚', 'AU'],
  ['巴西', 'BR'],
  ['新西兰', 'NZ'],
])
// Some exits share a continent in the ordinary list. Distinguish those
// here without changing the existing region filters or displayed latency.
const additionalExits: [string, RegExp][] = [
  ['CH', /🇨🇭|瑞士|switzerland|zurich|苏黎世/i],
  ['ES', /🇪🇸|西班牙|spain/i],
  ['IT', /🇮🇹|意大利|義大利|italy/i],
  ['SE', /🇸🇪|瑞典|sweden/i],
  ['FI', /🇫🇮|芬兰|芬蘭|finland/i],
  ['PL', /🇵🇱|波兰|波蘭|poland/i],
  ['AR', /🇦🇷|阿根廷|argentina/i],
  ['CL', /🇨🇱|智利|chile/i],
  ['ZA', /🇿🇦|南非|south africa/i],
  ['NG', /🇳🇬|尼日利亚|nigeria/i],
  ['KH', /🇰🇭|柬埔寨|cambodia/i],
  ['LA', /🇱🇦|老挝|寮國|laos/i],
  ['NP', /🇳🇵|尼泊尔|尼泊爾|nepal/i],
  ['BD', /🇧🇩|孟加拉|bangladesh/i],
]
const supportedCodes = new Set([
  ...codes.values(),
  ...additionalExits.map(([code]) => code),
])
function exitCode(name: string) {
  const exit = exitLabel(name).trim()
  if (/🇰🇵|朝鲜|朝鮮|北韩|北韓|north[ -]?korea/i.test(exit)) return
  const region = codes.get(regionOf(exit))
  if (region) return region
  const prefix = exit.match(/^([a-z]{2})(?=\d|\b|_)/i)?.[1].toUpperCase()
  if (prefix && supportedCodes.has(prefix)) return prefix
  return additionalExits.find(([, pattern]) => pattern.test(exit))?.[0]
}

export function normalizeAiExclusions(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return DEFAULT_AI_EXCLUSIONS
  if (value.trim().toLowerCase() === 'none') return 'none'
  const result = new Set<string>()
  for (const entry of value.split(/[,;，；、|\n]+/)) {
    const token = entry.trim()
    if (!token) continue
    const resolved = /^(中国|中國|大陆|大陸|china)$/i.test(token)
      ? 'CN'
      : exitCode(token)
    if (resolved) result.add(resolved)
    else
      for (const fallback of DEFAULT_AI_EXCLUSIONS.split(','))
        result.add(fallback)
  }
  return [...result].join(',') || DEFAULT_AI_EXCLUSIONS
}

export function aiNodeFilter(exclusions: string) {
  const excluded = new Set(exclusions.split(','))
  return (node: Pick<IProxyItem, 'type' | 'name' | 'all'>) => {
    if (
      !isAutoExit(node) ||
      /(?:不支持|不可用|无法使用|不解锁|不解鎖)\s*(?:AI|ChatGPT|GPT|Claude|Gemini)|(?:AI|ChatGPT|GPT|Claude|Gemini)\s*(?:不可用|不支持|无法使用|不解锁|不解鎖)/i.test(
        node.name,
      )
    )
      return false
    const code = exitCode(node.name)
    return !!code && !excluded.has(code)
  }
}

// Use existing samples from eligible exits only.
export async function chooseAiNode(
  group: IProxyGroupItem,
  eligible: ReturnType<typeof aiNodeFilter>,
  getDelay: (node: IProxyItem, group: string) => number,
  timeout: number,
  signal: AbortSignal,
) {
  const rows = await indexNodes(group, getDelay, signal, eligible)
  if (!rows) return
  return autoCandidate(rows, timeout, group.now)?.node
}
