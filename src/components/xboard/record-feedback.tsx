import { ForumOutlined, ReceiptLongOutlined } from '@mui/icons-material'
import { Box, Stack, Typography } from '@mui/material'
import type { ReactNode } from 'react'

export function RecordStatus({
  label,
  tone = 'text.secondary',
}: {
  label: string
  tone?: string
}) {
  return (
    <Typography
      component="span"
      variant="caption"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 0.8,
        color: tone,
        whiteSpace: 'nowrap',
        fontWeight: 550,
      }}
    >
      <Box
        component="span"
        sx={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          bgcolor: 'currentColor',
        }}
      />
      {label}
    </Typography>
  )
}

export function RecordEmpty({
  tickets = false,
  action,
}: {
  tickets?: boolean
  action: ReactNode
}) {
  const Icon = tickets ? ForumOutlined : ReceiptLongOutlined
  return (
    <Stack
      sx={{
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        py: 6,
        px: 2,
        minHeight: 230,
        bgcolor: 'background.paper',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 3,
      }}
    >
      <Box
        sx={{
          display: 'grid',
          placeItems: 'center',
          width: 68,
          height: 68,
          borderRadius: '50%',
          bgcolor: 'action.selected',
          mb: 2.25,
        }}
      >
        <Icon color="primary" sx={{ fontSize: 32 }} />
      </Box>
      <Typography variant="subtitle1" sx={{ fontSize: 17, fontWeight: 650 }}>
        {tickets ? '暂时还没有工单' : '暂无订单记录'}
      </Typography>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ mt: 0.75, mb: 2.5 }}
      >
        {tickets
          ? '提交问题后，你可以在这里查看客服回复、补充信息。'
          : '选购或续费套餐后，可在这里查看支付进度和费用明细。'}
      </Typography>
      {action}
    </Stack>
  )
}
