import { createContext, use } from 'react'

import type { aiNodeFilter } from '@/services/xboard/ai-mode'

export const AiModeContext = createContext<{
  enabled: boolean
  ready: boolean
  busy: boolean
  message: string
  eligible: ReturnType<typeof aiNodeFilter>
  toggle: () => void
  remember: (group: IProxyGroupItem) => void
  retry: () => void
} | null>(null)

export function useAiMode() {
  const value = use(AiModeContext)
  if (!value) throw new Error('Missing AiModeProvider')
  return value
}
