import { CreditCardRounded, RefreshRounded } from '@mui/icons-material'
import {
  Button,
  CircularProgress,
  InputAdornment,
  MenuItem,
  TextField,
} from '@mui/material'

import { getPaymentId, getPaymentLabel } from '@/services/xboard/order'

import type { usePaymentChoice } from './use-payment-choice'

export const PaymentChoice = ({
  choice,
  disabled,
}: {
  choice: ReturnType<typeof usePaymentChoice>
  disabled: boolean
}) => (
  <TextField
    select
    size="small"
    fullWidth
    label="支付方式"
    disabled={disabled || !choice.payments.length}
    value={choice.value}
    onChange={(event) => choice.select(event.target.value)}
    slotProps={{
      input: {
        startAdornment: (
          <InputAdornment position="start">
            <CreditCardRounded sx={{ fontSize: 18 }} />
          </InputAdornment>
        ),
      },
      select: { displayEmpty: true },
    }}
  >
    {choice.payments.length ? (
      choice.payments.map((payment) => {
        const id = getPaymentId(payment)
        return (
          <MenuItem key={id} value={id}>
            {getPaymentLabel(payment)}
          </MenuItem>
        )
      })
    ) : (
      <MenuItem value="">暂无可用支付方式</MenuItem>
    )}
  </TextField>
)

export const RefreshButton = ({
  label,
  busy,
  disabled,
  onClick,
}: {
  label: string
  busy: boolean
  disabled: boolean
  onClick: () => void
}) => (
  <Button
    size="small"
    variant="outlined"
    startIcon={
      busy ? <CircularProgress color="inherit" size={16} /> : <RefreshRounded />
    }
    disabled={disabled || busy}
    onClick={onClick}
    sx={{ flexShrink: 0 }}
  >
    {label}
  </Button>
)
