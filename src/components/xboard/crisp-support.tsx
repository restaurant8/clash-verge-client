import SupportAgentRounded from '@mui/icons-material/SupportAgentRounded'
import { Fab, Tooltip } from '@mui/material'
import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect } from 'react'

import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'
import { isTauriRuntime } from '@/utils/tauri'

let active = Promise.resolve()
const support = (site: string | null) => {
  active = active
    .then(() => invoke<void>('support_chat', { site }))
    .catch(() => {
      showNotice.error(
        site ? '无法打开在线客服，请使用工单联系支持' : '请关闭旧的客服窗口',
      )
    })
}

export const CrispSupport = () => {
  const { remote, sessionEpoch } = useXboard()
  const site = String(
    remote.remoteConfig.crisp_id ??
      remote.bootstrap?.remote_config?.crisp_id ??
      remote.bootstrap?.support?.crisp_id ??
      '',
  ).trim()
  const available = Boolean(site) && isTauriRuntime()
  const open = useCallback(() => {
    if (available) support(site)
  }, [available, site])
  useEffect(() => {
    if (!available) return
    window.addEventListener('muacloud:open-support', open)
    return () => {
      window.removeEventListener('muacloud:open-support', open)
      support(null)
    }
  }, [available, open, sessionEpoch])

  if (!available) return null
  return (
    <Tooltip title="在线客服" placement="left">
      <Fab
        size="small"
        color="primary"
        aria-label="在线客服"
        onClick={open}
        sx={{ position: 'fixed', bottom: 14, right: 16, zIndex: 1100 }}
      >
        <SupportAgentRounded />
      </Fab>
    </Tooltip>
  )
}
