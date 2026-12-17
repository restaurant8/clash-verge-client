import { Box, Stack, Typography } from '@mui/material'
import type { ReactNode } from 'react'

export const XboardPage = ({
  title,
  subtitle,
  action,
  children,
}: {
  title: string
  subtitle?: string
  action?: ReactNode
  children: ReactNode
}) => (
  <Box sx={{ height: '100%', display: 'flex', minWidth: 0 }}>
    <Box
      sx={{
        flex: 1,
        minWidth: 0,
        height: '100%',
        overflow: 'auto',
        boxSizing: 'border-box',
        p: 'clamp(16px, 2.5vw, 32px)',
        bgcolor: 'var(--page-background-color)',
      }}
    >
      <Stack
        direction="row"
        spacing={2}
        sx={{
          mb: 2.25,
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          minWidth: 0,
        }}
        data-tauri-drag-region="true"
      >
        <Box sx={{ minWidth: 0 }} data-tauri-drag-region="true">
          <Typography
            variant="h5"
            component="h1"
            sx={{
              fontSize: 23,
              fontWeight: 750,
              lineHeight: 1.3,
              letterSpacing: '-.4px',
            }}
          >
            {title}
          </Typography>
          {subtitle && (
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ mt: 0.5, fontSize: 13 }}
            >
              {subtitle}
            </Typography>
          )}
        </Box>
        {action}
      </Stack>
      {children}
    </Box>
  </Box>
)
