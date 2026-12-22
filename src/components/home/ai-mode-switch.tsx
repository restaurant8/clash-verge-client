import { AutoAwesomeRounded } from '@mui/icons-material'
import { Box, ButtonBase, Tooltip, alpha, useMediaQuery } from '@mui/material'

import { useAiMode } from '@/providers/ai-mode-context'

export function AiModeSwitch({ disabled }: { disabled: boolean }) {
  const { enabled, busy, toggle } = useAiMode()
  const compact = useMediaQuery('(max-width: 780px)')
  return (
    <Tooltip
      describeChild
      arrow
      placement={compact ? 'bottom' : 'top-start'}
      title={'开启后，按地区筛选，\n只选适合使用 AI 的节点。'}
      slotProps={{
        popper: {
          modifiers: [{ name: 'flip', options: { flipVariations: false } }],
        },
        arrow: { sx: { color: '#203b3d' } },
        tooltip: {
          sx: {
            maxWidth: 256,
            px: 1.5,
            py: 1,
            lineHeight: 1.7,
            whiteSpace: 'pre-line',
            fontSize: 13,
            bgcolor: '#203b3d',
            borderRadius: 1.5,
          },
        },
      }}
    >
      <ButtonBase
        role="switch"
        aria-label="AI 模式"
        aria-checked={enabled}
        aria-disabled={busy || disabled}
        onClick={() => {
          if (!busy && !disabled) toggle()
        }}
        sx={(theme) => {
          const { palette, transitions } = theme
          const accent = palette.primary.main
          return {
            position: compact ? 'static' : 'absolute',
            left: 'calc(100% + 38px)',
            top: '50%',
            transform: compact ? 'none' : 'translateY(-50%)',
            whiteSpace: 'nowrap',
            gap: 0.75,
            height: 36,
            px: 1.4,
            fontSize: 13,
            fontWeight: 600,
            borderRadius: '24px',
            color: enabled ? 'primary.main' : 'text.secondary',
            border: '1px solid',
            borderColor: enabled ? alpha(accent, 0.5) : 'divider',
            bgcolor: 'background.paper',
            backgroundImage: enabled
              ? 'linear-gradient(' + alpha(accent, 0.09) + ' 0 100%)'
              : undefined,
            boxShadow: '0 3px 12px ' + alpha(accent, enabled ? 0.13 : 0.05),
            transition: transitions.create([
              'color',
              'border-color',
              'box-shadow',
            ]),
            '&:hover': { borderColor: accent },
            '&.Mui-focusVisible': {
              outline: '2px solid',
              outlineColor: accent,
              outlineOffset: 3,
            },
            '&[aria-disabled=true]': { opacity: 0.6, cursor: 'wait' },
          }
        }}
      >
        <AutoAwesomeRounded sx={{ fontSize: 16 }} />
        AI 模式
        <Box
          component="span"
          aria-hidden="true"
          sx={(theme) => ({
            ml: 0.25,
            width: 26,
            height: 16,
            borderRadius: '16px',
            bgcolor: enabled ? 'primary.main' : 'action.disabled',
            transition: theme.transitions.create('background-color'),
            '&::before': {
              content: '""',
              display: 'block',
              width: 12,
              height: 12,
              borderRadius: '50%',
              bgcolor: '#fff',
              m: '2px',
              boxShadow: '0 1px 2px #0002',
              transform: enabled ? 'translateX(10px)' : 'none',
              transition: theme.transitions.create('transform', {
                duration: 180,
              }),
            },
          })}
        />
      </ButtonBase>
    </Tooltip>
  )
}
