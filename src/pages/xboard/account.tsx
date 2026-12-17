import {
  DataUsageRounded,
  CurrencyExchangeRounded,
  GroupsRounded,
  LogoutRounded,
  NotificationsRounded,
  OpenInNewRounded,
  SmartToyRounded,
  VpnKeyRounded,
} from '@mui/icons-material'
import {
  Alert,
  alpha,
  Avatar,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  Switch,
  Typography,
} from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { useLockFn } from 'ahooks'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty, XboardPanel } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { openWebUrl } from '@/services/cmds'
import {
  formatBytes,
  formatDateTime,
  formatCurrency,
} from '@/services/xboard/format'
import type { XboardRecord } from '@/services/xboard/types'

import { RefreshButton } from './commerce'
import { CommissionHistory, InviteShare } from './invite'

const asRecord = (value: unknown): XboardRecord =>
  value && typeof value === 'object' ? (value as XboardRecord) : {}

const numberValue = (value: unknown) => {
  const number = Number(value ?? 0)
  return Number.isFinite(number) ? number : 0
}

const flagOn = (value: unknown) =>
  value === true || value === 1 || value === '1' || value === 'true'

const normalizeUrl = (value: unknown) => {
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (text.startsWith('@')) return `https://t.me/${text.slice(1)}`
  if (/^https?:\/\//i.test(text)) return text
  if (/^t\.me\//i.test(text) || /^telegram\.me\//i.test(text)) {
    return `https://${text}`
  }
  if (!text.includes('.') && !text.includes('/')) return `https://t.me/${text}`
  return text
}

const AccountPage = () => {
  const {
    session,
    sessionEpoch,
    userInfo,
    subscribeInfo,
    client,
    remote,
    appConfig,
    refreshAccount,
    logout,
    accountHydrated,
  } = useXboard()
  const [confirm, setConfirm] = useState<'transfer' | 'reset' | null>(null)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState<'success' | 'error' | 'info'>(
    'info',
  )
  const [refreshingAccount, setRefreshingAccount] = useState(false)
  const [resettingSecurity, setResettingSecurity] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const [loadingExtras, setLoadingExtras] = useState(false)
  const [savingReminder, setSavingReminder] = useState<
    'remind_expire' | 'remind_traffic' | null
  >(null)
  const [commConfig, setCommConfig] = useState<XboardRecord>({})
  const features = appConfig?.features ?? remote.bootstrap?.features ?? {}
  const inviteEnabled = ![false, 0, '0', 'false'].includes(
    features.enable_invite_system,
  )
  const commissionEnabled = ![false, 0, '0', 'false'].includes(
    features.enable_commission_system,
  )
  const invite = useQuery({
    queryKey: ['account-invite', session?.loggedInAt, sessionEpoch],
    queryFn: () =>
      session ? client.inviteInfo(session.authData) : Promise.resolve({}),
    enabled: Boolean(session) && (inviteEnabled || commissionEnabled),
    gcTime: 0,
    retry: false,
  })
  const inviteInfo = asRecord(invite.data)
  const [telegramBot, setTelegramBot] = useState<XboardRecord>({})
  const [reminderOverrides, setReminderOverrides] = useState<
    Partial<Record<'remind_expire' | 'remind_traffic', boolean>>
  >({})

  const loadAccountExtras = useLockFn(
    useCallback(async () => {
      if (!session) return
      setLoadingExtras(true)
      try {
        const [commPayload, botPayload] = await Promise.all([
          client.userCommConfig(session.authData).catch(() => ({})),
          client.telegramBotInfo(session.authData).catch(() => ({})),
        ])
        setCommConfig(asRecord(commPayload))
        setTelegramBot(asRecord(botPayload))
      } finally {
        setLoadingExtras(false)
      }
    }, [client, session]),
  )

  useEffect(() => {
    void loadAccountExtras()
  }, [loadAccountExtras])

  const resetSecurity = useLockFn(async () => {
    if (!session) return
    setResettingSecurity(true)
    setMessage('')
    try {
      await client.resetSecurity(session.authData)
      const synced = await refreshAccount().catch(() => false)
      setMessageType(synced ? 'success' : 'info')
      setMessage(
        synced
          ? '订阅已重置，请重新连接。其他设备需要重新导入订阅。'
          : '订阅已重置，同步尚未完成。请刷新账户，无需再次重置。',
      )
    } catch (error) {
      setMessageType('error')
      setMessage(error instanceof Error ? error.message : '重置订阅失败')
    } finally {
      setResettingSecurity(false)
    }
  })

  const refreshAccountInfo = useLockFn(async () => {
    setRefreshingAccount(true)
    try {
      const [synced] = await Promise.all([
        refreshAccount(),
        loadAccountExtras(),
        (inviteEnabled || commissionEnabled) && invite.refetch(),
      ])
      setMessageType(synced ? 'success' : 'info')
      setMessage(
        synced ? '账户和订阅已同步。' : '账户或订阅同步失败，请稍后刷新。',
      )
      if (synced) setReminderOverrides({})
    } catch {
      setMessageType('error')
      setMessage('账户刷新失败，请稍后重试。')
    } finally {
      setRefreshingAccount(false)
    }
  })

  const updateReminder = useLockFn(
    async (key: 'remind_expire' | 'remind_traffic', checked: boolean) => {
      if (!session) return
      setReminderOverrides((prev) => ({ ...prev, [key]: checked }))
      setSavingReminder(key)
      setMessage('')
      try {
        await client.updateUser(session.authData, {
          [key]: checked ? 1 : 0,
        })
        if (!(await refreshAccount().catch(() => false))) {
          setMessageType('info')
          setMessage('通知设置已保存，请稍后刷新账户同步。')
          return
        }
        setReminderOverrides((prev) => {
          const next = { ...prev }
          delete next[key]
          return next
        })
        setMessageType('success')
        setMessage('通知设置已保存')
      } catch (error) {
        setReminderOverrides((prev) => {
          const next = { ...prev }
          delete next[key]
          return next
        })
        setMessageType('error')
        setMessage(error instanceof Error ? error.message : '通知设置保存失败')
      } finally {
        setSavingReminder(null)
      }
    },
  )

  const inviteStat = Array.isArray(inviteInfo.stat) ? inviteInfo.stat : []
  const rate = inviteInfo.commission_rate ?? inviteStat[3]
  const currency = String(commConfig.currency || 'CNY')
  const balance = numberValue(userInfo?.balance)
  const commissionBalance = numberValue(
    userInfo?.commission_balance ?? inviteStat[4],
  )
  const expireReminder =
    reminderOverrides.remind_expire ?? flagOn(userInfo?.remind_expire)
  const trafficReminder =
    reminderOverrides.remind_traffic ?? flagOn(userInfo?.remind_traffic)

  const transferRebate = useLockFn(async () => {
    if (!session || commissionBalance <= 0) return
    setTransferring(true)
    setMessage('')
    try {
      await client.transferCommission(
        session.authData,
        Math.trunc(commissionBalance),
      )
      const synced = await refreshAccount().catch(() => false)
      setMessageType(synced ? 'success' : 'info')
      setMessage(
        synced
          ? '返利已转换到余额'
          : '返利已转换到余额，请刷新账户同步，无需重复转换。',
      )
      if (synced) {
        await Promise.allSettled([
          loadAccountExtras(),
          (inviteEnabled || commissionEnabled) && invite.refetch(),
        ])
      }
    } catch (error) {
      setMessageType('error')
      setMessage(error instanceof Error ? error.message : '返利转换失败')
    } finally {
      setTransferring(false)
    }
  })

  const openUrl = (url: string) => {
    if (url) void openWebUrl(url)
  }

  const telegramBotUrl = useMemo(() => {
    const username = String(telegramBot.username ?? '').replace(/^@/, '')
    if (username) return `https://t.me/${username}`
    return normalizeUrl(remote.remoteConfig.telegram_bot)
  }, [remote.remoteConfig.telegram_bot, telegramBot.username])

  const telegramGroupUrl = useMemo(
    () =>
      normalizeUrl(
        commConfig.telegram_discuss_link || remote.remoteConfig.tg_channel,
      ),
    [commConfig.telegram_discuss_link, remote.remoteConfig.tg_channel],
  )

  if (!session) {
    return (
      <XboardPage title="我的账户" subtitle="登录后展示账户和订阅信息。">
        <XboardEmpty title="请先登录" />
      </XboardPage>
    )
  }

  const email = String(userInfo?.email || session.email || '我的账户')
  const used = numberValue(subscribeInfo?.u) + numberValue(subscribeInfo?.d)
  const plan = subscribeInfo?.plan?.name
  const expires = subscribeInfo?.expired_at
  const planStatus = plan
    ? [
        plan,
        expires === undefined
          ? ''
          : Number(expires) > 0
            ? `到期时间 ${formatDateTime(expires)}`
            : '不限期',
      ]
        .filter(Boolean)
        .join(' · ')
    : accountHydrated
      ? '暂未开通套餐'
      : '正在同步套餐…'
  const working =
    transferring ||
    refreshingAccount ||
    resettingSecurity ||
    Boolean(savingReminder)
  const money = (value: unknown) => formatCurrency(value, currency)
  const profileStats: {
    label: string
    value: string
    canTransfer?: boolean
  }[] = [
    {
      label: '已用流量',
      value: accountHydrated || subscribeInfo ? formatBytes(used) : '—',
    },
    {
      label: '账户余额',
      value: accountHydrated || userInfo ? money(balance) : '—',
    },
    ...(commissionEnabled
      ? [
          {
            label: '可用返利',
            canTransfer: true,
            value:
              userInfo?.commission_balance != null || inviteStat[4] != null
                ? money(commissionBalance)
                : '—',
          },
        ]
      : []),
  ]
  const inviteStats = [
    ['已邀请', `${numberValue(inviteStat[0])} 人`],
    ['累计返利', money(inviteStat[1])],
    ['确认中', money(inviteStat[2])],
    ...(rate != null ? [['返利比例', `${numberValue(rate)}%`]] : []),
  ]
  const reminders = [
    {
      key: 'remind_expire',
      label: '套餐到期邮件提醒',
      checked: expireReminder,
      Icon: NotificationsRounded,
    },
    {
      key: 'remind_traffic',
      label: '流量不足邮件提醒',
      checked: trafficReminder,
      Icon: DataUsageRounded,
    },
  ] as const

  return (
    <XboardPage
      title="我的账户"
      subtitle={
        inviteEnabled
          ? '查看套餐和余额，管理邀请与邮件提醒。'
          : '查看套餐和余额，管理邮件提醒和订阅安全。'
      }
      action={
        <RefreshButton
          label="刷新账户"
          busy={refreshingAccount || loadingExtras}
          disabled={working}
          onClick={() => void refreshAccountInfo()}
        />
      }
    >
      <Stack spacing={2}>
        {message && (
          <Alert
            severity={messageType}
            onClose={() => setMessage('')}
            sx={{ position: 'sticky', top: 0, zIndex: 1 }}
          >
            {message}
          </Alert>
        )}

        <XboardPanel>
          <Stack direction="row" spacing={1.75} sx={{ alignItems: 'center' }}>
            <Avatar
              aria-hidden="true"
              sx={(theme) => ({
                width: 48,
                height: 48,
                bgcolor: alpha(theme.palette.primary.main, 0.11),
                color: 'primary.main',
                fontWeight: 750,
                fontSize: 22,
              })}
            >
              {Array.from(email)[0]?.toUpperCase()}
            </Avatar>
            <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              <Typography
                sx={{ fontSize: 18, fontWeight: 750, userSelect: 'text' }}
              >
                {email}
              </Typography>
              <Typography color="text.secondary" sx={{ mt: 0.4, fontSize: 13 }}>
                {planStatus}
              </Typography>
            </Box>
            <Button
              size="small"
              color="inherit"
              startIcon={<LogoutRounded />}
              onClick={() => void logout()}
              sx={{
                flexShrink: 0,
                color: 'text.secondary',
                '&:hover': { color: 'error.main' },
              }}
            >
              退出登录
            </Button>
          </Stack>
          <Divider sx={{ my: 2 }} />
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: commissionEnabled
                ? '1fr 1fr 1.55fr'
                : '1fr 1fr',
            }}
          >
            {profileStats.map(({ label, value, canTransfer }, index) => (
              <Stack
                key={label}
                direction="row"
                spacing={1}
                useFlexGap
                sx={{
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  minWidth: 0,
                  pl: index ? 2.25 : 0,
                  pr: index === profileStats.length - 1 ? 0 : 1,
                  borderLeft: index ? '1px solid' : 'none',
                  borderColor: 'divider',
                }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontSize: 13 }} color="text.secondary">
                    {label}
                  </Typography>
                  <Typography
                    sx={{
                      mt: 0.3,
                      fontSize: 18,
                      fontWeight: 750,
                      fontVariantNumeric: 'tabular-nums',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {value}
                  </Typography>
                </Box>
                {canTransfer && (
                  <Button
                    variant="outlined"
                    size="small"
                    startIcon={
                      transferring ? (
                        <CircularProgress color="inherit" size={15} />
                      ) : (
                        <CurrencyExchangeRounded />
                      )
                    }
                    disabled={working || commissionBalance <= 0}
                    onClick={() => setConfirm('transfer')}
                  >
                    转换到余额
                  </Button>
                )}
              </Stack>
            ))}
          </Box>
        </XboardPanel>

        {(inviteEnabled || commissionEnabled) && (
          <XboardPanel
            title={
              inviteEnabled
                ? commissionEnabled
                  ? '邀请返利'
                  : '邀请好友'
                : '返利'
            }
            action={
              commissionEnabled && <CommissionHistory currency={currency} />
            }
          >
            {invite.isPending ? (
              <CircularProgress size={20} aria-label="正在加载邀请信息" />
            ) : invite.isError ? (
              <Alert
                severity="error"
                action={
                  <Button onClick={() => void invite.refetch()}>重试</Button>
                }
              >
                邀请信息加载失败
              </Alert>
            ) : (
              <Stack spacing={1.75}>
                {commissionEnabled && (
                  <Box
                    sx={{
                      display: 'grid',
                      gridTemplateColumns: `repeat(${inviteStats.length}, minmax(0,1fr))`,
                      gap: 1,
                    }}
                  >
                    {inviteStats.map(([label, value]) => (
                      <Box key={label}>
                        <Typography
                          color="text.secondary"
                          sx={{ fontSize: 13 }}
                        >
                          {label}
                        </Typography>
                        <Typography
                          sx={{
                            fontSize: 16,
                            fontWeight: 700,
                            mt: 0.25,
                            fontVariantNumeric: 'tabular-nums',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {value}
                        </Typography>
                      </Box>
                    ))}
                  </Box>
                )}
                {inviteEnabled && (
                  <InviteShare
                    codes={inviteInfo.codes}
                    refresh={invite.refetch}
                  />
                )}
              </Stack>
            )}
          </XboardPanel>
        )}

        <XboardPanel title="通知与安全">
          <Stack spacing={1.25} divider={<Divider />}>
            {reminders.map(({ key, label, checked, Icon }) => (
              <Stack
                component="label"
                key={key}
                direction="row"
                spacing={1.4}
                sx={{
                  alignItems: 'center',
                  cursor: working ? 'default' : 'pointer',
                }}
              >
                <Icon fontSize="small" color="action" />
                <Typography variant="body2" sx={{ flex: 1 }}>
                  {label}
                </Typography>
                {savingReminder === key && <CircularProgress size={16} />}
                <Switch
                  checked={checked}
                  disabled={working}
                  onChange={(event) =>
                    void updateReminder(key, event.target.checked)
                  }
                />
              </Stack>
            ))}
            <Stack
              direction="row"
              spacing={1.4}
              sx={{ alignItems: 'center', pt: 0.5 }}
            >
              <VpnKeyRounded color="action" fontSize="small" />
              <Box sx={{ flex: 1 }}>
                <Typography variant="body2">订阅安全</Typography>
                <Typography variant="caption" color="text.secondary">
                  如果订阅链接泄露，可以重置链接让旧链接失效。
                </Typography>
              </Box>
              <Button
                size="small"
                color="warning"
                variant="outlined"
                disabled={working}
                startIcon={
                  resettingSecurity ? (
                    <CircularProgress color="inherit" size={16} />
                  ) : undefined
                }
                onClick={() => setConfirm('reset')}
              >
                重置订阅
              </Button>
            </Stack>
          </Stack>
        </XboardPanel>

        {(telegramBotUrl || telegramGroupUrl) && (
          <XboardPanel>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Typography variant="subtitle1" sx={{ flex: 1, fontWeight: 700 }}>
                Telegram
              </Typography>
              {telegramBotUrl && (
                <Button
                  size="small"
                  startIcon={<SmartToyRounded />}
                  endIcon={<OpenInNewRounded />}
                  onClick={() => openUrl(telegramBotUrl)}
                >
                  Telegram 机器人
                </Button>
              )}
              {telegramGroupUrl && (
                <Button
                  size="small"
                  startIcon={<GroupsRounded />}
                  endIcon={<OpenInNewRounded />}
                  onClick={() => openUrl(telegramGroupUrl)}
                >
                  Telegram 群组
                </Button>
              )}
            </Stack>
          </XboardPanel>
        )}
      </Stack>
      {confirm && (
        <Dialog open fullWidth maxWidth="xs" onClose={() => setConfirm(null)}>
          <DialogTitle>
            {confirm === 'reset'
              ? '重置订阅链接？'
              : '把全部返利转到账户余额？'}
          </DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary">
              {confirm === 'reset'
                ? '旧链接将失效。重置后请重新连接，其他设备需要重新导入订阅。'
                : `将转入 ${money(commissionBalance)}。购买或续费套餐时，系统会优先使用账户余额。`}
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button color="inherit" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button
              variant="contained"
              color={confirm === 'reset' ? 'warning' : 'primary'}
              disableElevation
              disabled={
                working || (confirm === 'transfer' && commissionBalance <= 0)
              }
              onClick={() => {
                if (confirm === 'reset') void resetSecurity()
                else void transferRebate()
                setConfirm(null)
              }}
            >
              {confirm === 'reset' ? '确认重置' : '确认转换'}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </XboardPage>
  )
}

export default AccountPage
