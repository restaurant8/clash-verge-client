import {
  ChevronRightRounded,
  PublicRounded,
  CloseRounded,
} from '@mui/icons-material'
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
} from '@mui/material'
import { useState } from 'react'

import { NodeBrowser } from '@/components/xboard/node-browser'
import { useNodeGroups } from '@/hooks/use-node-groups'
import { useVerge } from '@/hooks/use-verge'
import { useLiveProxyView } from '@/providers/app-data-context'
import { useDelayDisplay } from '@/providers/delay-display-context'
import delayManager from '@/services/delay'

export const CurrentNodeSelector = ({ ready = true }: { ready?: boolean }) => {
  const { mode, group, pending } = useNodeGroups()
  const { verge } = useVerge()
  const { latencyLabel } = useDelayDisplay()
  const [open, setOpen] = useState(false)
  const current = group?.all.find((p) => p.name === group.now)
  const available = ready && !!group && !pending
  const timeout = verge?.default_latency_timeout || 10000
  const delay =
    current && available ? delayManager.getDelayFix(current, group.name) : -1
  useLiveProxyView(
    available && current && !open && delay === -1 ? 'startup' : false,
  )
  const name =
    mode === 'direct'
      ? '直连模式'
      : !ready
        ? '同步账户信息中'
        : pending
          ? '正在加载节点…'
          : (current?.name ?? '选择节点')
  return (
    <>
      <Button
        variant="outlined"
        color="inherit"
        fullWidth
        onClick={() => setOpen(true)}
        disabled={!available}
        aria-haspopup="dialog"
        sx={{
          height: 62,
          px: 2,
          gap: 1.5,
          borderColor: 'divider',
          borderRadius: 2.5,
          bgcolor: 'background.paper',
          textTransform: 'none',
          '&.Mui-disabled': { color: 'text.secondary' },
        }}
      >
        <PublicRounded color="primary" />
        <Stack sx={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
          <Typography variant="caption" color="text.secondary">
            当前节点
          </Typography>
          <Typography noWrap variant="body2" sx={{ fontWeight: 700 }}>
            {name}
          </Typography>
        </Stack>
        {current && available && (
          <Typography
            variant="body2"
            sx={{
              color:
                delayManager.formatDelayColor(delay, timeout) ||
                'text.secondary',
              flexShrink: 0,
              whiteSpace: 'nowrap',
              fontVariantNumeric: 'tabular-nums',
              fontWeight: delay >= 0 ? 600 : 400,
              textTransform: 'none',
            }}
          >
            {latencyLabel(delay, timeout, current)}
          </Typography>
        )}
        {available && <ChevronRightRounded color="action" />}
      </Button>
      {open && available && (
        <Dialog
          open
          maxWidth="sm"
          fullWidth
          onClose={() => setOpen(false)}
          aria-labelledby="choose-node"
        >
          <DialogTitle id="choose-node">
            选择节点
            <IconButton
              aria-label="关闭"
              sx={{ float: 'right' }}
              onClick={() => setOpen(false)}
            >
              <CloseRounded />
            </IconButton>
          </DialogTitle>
          <DialogContent
            sx={{ height: 'min(530px,70vh)', pt: '8px !important' }}
          >
            <NodeBrowser onSelect={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
