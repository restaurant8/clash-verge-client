import {
  AddCommentRounded,
  CloseRounded,
  OpenInNewRounded,
  RefreshRounded,
  SendRounded,
  SupportAgentRounded,
} from '@mui/icons-material'
import {
  Alert,
  alpha,
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useMemo, useState } from 'react'

import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty, XboardPanel } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { openWebUrl } from '@/services/cmds'
import { formatDateTime } from '@/services/xboard/format'

import { getId, listFrom } from './utils'

const levelText = (level: unknown) => {
  const map: Record<string, string> = {
    '0': '低',
    '1': '普通',
    '2': '高',
  }
  return map[String(level ?? '1')] ?? '普通'
}

const statusText = (status: unknown) => {
  const map: Record<string, string> = {
    '0': '处理中',
    '1': '已关闭',
  }
  return map[String(status ?? '0')] ?? '处理中'
}

const statusColor = (status: unknown): 'success' | 'default' =>
  String(status ?? '0') === '1' ? 'default' : 'success'

const normalizeUrl = (value: unknown) => {
  const text = String(value ?? '').trim()
  if (!text) return ''
  return /^https?:\/\//i.test(text) ? text : `https://${text}`
}

const ticketTitle = (ticket: any, index: number) =>
  String(ticket?.subject ?? ticket?.title ?? `工单 ${index + 1}`)

const ticketDate = (value: unknown) => (value ? formatDateTime(value) : '-')

const messageText = (item: any) =>
  String(item?.message ?? item?.content ?? item?.text ?? JSON.stringify(item))

const TicketsPage = () => {
  const {
    session,
    client,
    appConfig,
    remote,
    resourceCache,
    loadTickets,
    loadTicketDetail,
  } = useXboard()
  const [selectedIdOverride, setSelectedIdOverride] = useState<string>('')
  const [composing, setComposing] = useState(false)
  const [subject, setSubject] = useState('')
  const [level, setLevel] = useState('1')
  const [message, setMessage] = useState('')
  const [reply, setReply] = useState('')
  const [feedback, setFeedback] = useState('')
  const [feedbackType, setFeedbackType] = useState<
    'success' | 'error' | 'info'
  >('info')
  const [creating, setCreating] = useState(false)
  const [replying, setReplying] = useState(false)
  const [closing, setClosing] = useState(false)
  const [openingOfficial, setOpeningOfficial] = useState(false)
  const [refreshingTickets, setRefreshingTickets] = useState(false)

  const ticketMustWaitReply = Boolean(
    appConfig?.features?.ticket_must_wait_reply,
  )

  useEffect(() => {
    void loadTickets()
  }, [loadTickets])

  const tickets = useMemo(
    () => resourceCache.tickets ?? [],
    [resourceCache.tickets],
  )
  const firstTicketId = useMemo(
    () => String(getId(tickets[0]) ?? ''),
    [tickets],
  )
  const selectedId = useMemo(() => {
    if (
      selectedIdOverride &&
      tickets.some((ticket) => String(getId(ticket)) === selectedIdOverride)
    ) {
      return selectedIdOverride
    }
    return firstTicketId
  }, [firstTicketId, selectedIdOverride, tickets])
  const detail = selectedId
    ? resourceCache.ticketDetails[selectedId]
    : undefined
  const hasCrisp = Boolean(remote.remoteConfig.crisp_id)
  const fallbackOfficialUrl =
    normalizeUrl(remote.remoteConfig.official_url) ||
    normalizeUrl(remote.remoteConfig.APP_URL) ||
    remote.activeApiDomain

  useEffect(() => {
    if (selectedId) void loadTicketDetail(selectedId)
  }, [loadTicketDetail, selectedId])

  const selectedTicket = useMemo(
    () => tickets.find((ticket) => String(getId(ticket)) === selectedId),
    [selectedId, tickets],
  )

  const selectedStatus = selectedTicket?.status ?? detail?.status
  const selectedClosed = String(selectedStatus ?? '0') === '1'

  const createTicket = useLockFn(async () => {
    if (!session) return
    setFeedback('')
    setCreating(true)
    try {
      await client.createTicket(session.authData, {
        subject: subject.trim(),
        level: Number(level),
        message: message.trim(),
      })
      setComposing(false)
      setSubject('')
      setMessage('')
      setFeedbackType('success')
      setFeedback('工单已提交')
      await loadTickets(true)
    } catch (error) {
      setFeedbackType('error')
      setFeedback(error instanceof Error ? error.message : '提交工单失败')
    } finally {
      setCreating(false)
    }
  })

  const replyTicket = useLockFn(async () => {
    if (!session || !selectedId) return
    setFeedback('')
    setReplying(true)
    try {
      if (ticketMustWaitReply && detail?.last_reply_from === 'user') {
        throw new Error('请等待回复后再继续追加消息')
      }
      await client.replyTicket(session.authData, {
        id: selectedId,
        message: reply.trim(),
      })
      setReply('')
      setFeedbackType('success')
      setFeedback('回复已发送')
      await loadTicketDetail(selectedId, true)
    } catch (error) {
      setFeedbackType('error')
      setFeedback(error instanceof Error ? error.message : '回复失败')
    } finally {
      setReplying(false)
    }
  })

  const closeTicket = useLockFn(async () => {
    if (!session || !selectedId) return
    setFeedback('')
    setClosing(true)
    try {
      await client.closeTicket(session.authData, { id: selectedId })
      setFeedbackType('success')
      setFeedback('工单已关闭')
      await loadTickets(true)
      await loadTicketDetail(selectedId, true)
    } catch (error) {
      setFeedbackType('error')
      setFeedback(error instanceof Error ? error.message : '关闭工单失败')
    } finally {
      setClosing(false)
    }
  })

  const refreshTickets = useLockFn(async () => {
    setRefreshingTickets(true)
    try {
      await loadTickets(true)
    } finally {
      setRefreshingTickets(false)
    }
  })

  const openOfficialWebsite = useLockFn(async () => {
    if (!session) return
    setOpeningOfficial(true)
    try {
      const quickUrl = await client.quickLoginUrl(session.authData, 'dashboard')
      await openWebUrl(quickUrl || fallbackOfficialUrl)
    } catch {
      await openWebUrl(fallbackOfficialUrl)
    } finally {
      setOpeningOfficial(false)
    }
  })

  const openOnlineSupport = () => {
    const crisp = (window as any).$crisp
    if (crisp?.push) {
      crisp.push(['do', 'chat:show'])
      crisp.push(['do', 'chat:open'])
    }
  }

  const messages: any[] = listFrom(
    detail?.message ?? detail?.messages ?? detail,
  )

  if (!session) {
    return (
      <XboardPage title="客服">
        <XboardEmpty title="请先登录" description="登录后才能提交工单。" />
      </XboardPage>
    )
  }

  const showForm = composing || !selectedId
  const waiting = ticketMustWaitReply && detail?.last_reply_from === 'user'
  const refresh = (
    <Tooltip title="刷新工单">
      <span>
        <IconButton
          aria-label="刷新工单"
          size="small"
          disabled={refreshingTickets}
          onClick={() => void refreshTickets()}
        >
          {refreshingTickets ? (
            <CircularProgress color="inherit" size={18} />
          ) : (
            <RefreshRounded fontSize="small" />
          )}
        </IconButton>
      </span>
    </Tooltip>
  )

  return (
    <XboardPage
      title="客服"
      action={
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: 'center', flexWrap: 'wrap' }}
        >
          <Button
            startIcon={
              openingOfficial ? (
                <CircularProgress color="inherit" size={16} />
              ) : (
                <OpenInNewRounded />
              )
            }
            disabled={openingOfficial || !fallbackOfficialUrl}
            onClick={() => void openOfficialWebsite()}
          >
            官方网站
          </Button>
          {hasCrisp && (
            <Button
              variant="outlined"
              startIcon={<SupportAgentRounded />}
              onClick={openOnlineSupport}
            >
              在线客服
            </Button>
          )}
          {!showForm && (
            <Button
              variant="contained"
              startIcon={<AddCommentRounded />}
              onClick={() => {
                setComposing(true)
                setFeedback('')
              }}
            >
              新建工单
            </Button>
          )}
        </Stack>
      }
    >
      <Stack spacing={1.5}>
        {feedback && (
          <Alert
            severity={feedbackType}
            onClose={() => setFeedback('')}
            sx={{ overflowWrap: 'anywhere' }}
          >
            {feedback}
          </Alert>
        )}
        <Box
          sx={{
            '--ticket-height': 'clamp(400px, calc(100vh - 154px), 780px)',
            display: 'grid',
            gridTemplateColumns: selectedId
              ? {
                  xs: 'minmax(0,1fr)',
                  sm: 'clamp(194px, 24vw, 286px) minmax(0,1fr)',
                }
              : 'minmax(0,1fr)',
            gap: 1.75,
            alignItems: 'start',
          }}
        >
          {selectedId && (
            <XboardPanel
              title="我的工单"
              action={refresh}
              sx={{
                p: 1.5,
                display: 'flex',
                flexDirection: 'column',
                height: { xs: 'auto', sm: 'var(--ticket-height)' },
                boxSizing: 'border-box',
                '& > .MuiStack-root:first-of-type': { pl: 0.75, mb: 1 },
              }}
            >
              <Stack
                spacing={0.75}
                sx={{
                  minHeight: 0,
                  overflowY: 'auto',
                  maxHeight: { xs: 210, sm: 'none' },
                }}
              >
                {tickets.map((ticket, index) => {
                  const id = String(getId(ticket) ?? index)
                  const selected = selectedId === id && !showForm
                  const title = ticketTitle(ticket, index)
                  return (
                    <ButtonBase
                      key={id}
                      aria-pressed={selected}
                      onClick={() => {
                        setSelectedIdOverride(id)
                        setComposing(false)
                      }}
                      sx={(theme) => ({
                        display: 'block',
                        p: 1.4,
                        textAlign: 'left',
                        flexShrink: 0,
                        borderRadius: '11px',
                        border: '1px solid',
                        borderColor: selected
                          ? alpha(theme.palette.primary.main, 0.36)
                          : 'transparent',
                        bgcolor: selected
                          ? alpha(theme.palette.primary.main, 0.085)
                          : 'transparent',
                        '&:hover, &.Mui-focusVisible': {
                          bgcolor: alpha(theme.palette.primary.main, 0.11),
                        },
                      })}
                    >
                      <Typography
                        component="span"
                        title={title}
                        noWrap
                        sx={{
                          display: 'block',
                          fontSize: 14,
                          fontWeight: 650,
                          mb: 0.65,
                        }}
                      >
                        {title}
                      </Typography>
                      <Typography
                        component="span"
                        color="text.secondary"
                        variant="caption"
                        sx={{ display: 'block' }}
                      >
                        {ticketDate(ticket.created_at)}
                      </Typography>
                      <Box
                        component="span"
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          mt: 0.75,
                          gap: 0.5,
                        }}
                      >
                        <Typography
                          component="span"
                          variant="caption"
                          sx={{
                            fontWeight: 600,
                            color:
                              statusColor(ticket.status) === 'default'
                                ? 'text.secondary'
                                : 'primary.main',
                          }}
                        >
                          {statusText(ticket.status)}
                        </Typography>
                        <Typography
                          component="span"
                          variant="caption"
                          color="text.secondary"
                        >
                          {levelText(ticket.level)}优先级
                        </Typography>
                      </Box>
                    </ButtonBase>
                  )
                })}
              </Stack>
            </XboardPanel>
          )}
          {showForm ? (
            <XboardPanel
              title="新建工单"
              action={
                selectedId ? (
                  <Button size="small" onClick={() => setComposing(false)}>
                    返回对话
                  </Button>
                ) : (
                  refresh
                )
              }
            >
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ mb: 2.5 }}
              >
                请描述遇到的问题，提交后可在这里查看客服回复。
              </Typography>
              <Stack spacing={2}>
                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: {
                      xs: '1fr',
                      sm: 'minmax(0,1fr) 122px',
                    },
                    gap: 1.5,
                  }}
                >
                  <TextField
                    label="问题标题"
                    placeholder="例如，连接后无法打开网页"
                    value={subject}
                    onChange={(event) => setSubject(event.target.value)}
                    fullWidth
                  />
                  <TextField
                    select
                    label="优先级"
                    value={level}
                    onChange={(event) => setLevel(event.target.value)}
                    fullWidth
                  >
                    <MenuItem value="0">低</MenuItem>
                    <MenuItem value="1">普通</MenuItem>
                    <MenuItem value="2">高</MenuItem>
                  </TextField>
                </Box>
                <TextField
                  label="问题描述"
                  placeholder="你做了哪些操作？出现了什么提示？请勿填写密码或验证码。"
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  fullWidth
                  multiline
                  minRows={5}
                  maxRows={10}
                />
                <Button
                  variant="contained"
                  startIcon={
                    creating ? (
                      <CircularProgress color="inherit" size={16} />
                    ) : (
                      <SendRounded />
                    )
                  }
                  disabled={creating || !subject.trim() || !message.trim()}
                  onClick={() => void createTicket()}
                  sx={{ alignSelf: 'flex-end', minHeight: 40 }}
                >
                  提交工单
                </Button>
              </Stack>
            </XboardPanel>
          ) : (
            <XboardPanel
              sx={{
                height: 'var(--ticket-height)',
                display: 'flex',
                flexDirection: 'column',
                boxSizing: 'border-box',
                minWidth: 0,
              }}
            >
              <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center', justifyContent: 'space-between' }}
              >
                <Typography
                  component="h2"
                  sx={{
                    fontSize: 16,
                    fontWeight: 700,
                    overflowWrap: 'anywhere',
                    maxHeight: 72,
                    overflowY: 'auto',
                  }}
                >
                  {selectedTicket?.subject ??
                    selectedTicket?.title ??
                    '工单详情'}
                </Typography>
                {!selectedClosed && (
                  <Button
                    size="small"
                    color="error"
                    startIcon={
                      closing ? (
                        <CircularProgress color="inherit" size={16} />
                      ) : (
                        <CloseRounded />
                      )
                    }
                    disabled={closing}
                    onClick={() => void closeTicket()}
                    sx={{ flexShrink: 0 }}
                  >
                    关闭工单
                  </Button>
                )}
              </Stack>
              <Stack
                direction="row"
                spacing={1.25}
                sx={{
                  mt: 0.75,
                  mb: 1.75,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                }}
              >
                <Chip
                  label={statusText(selectedStatus)}
                  size="small"
                  color={statusColor(selectedStatus)}
                  variant="outlined"
                />
                <Typography variant="caption" color="text.secondary">
                  工单 #{selectedId}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {levelText(selectedTicket?.level ?? detail?.level)}优先级
                </Typography>
              </Stack>
              <Divider />
              <Stack
                key={selectedId}
                spacing={2}
                sx={{
                  minHeight: 0,
                  flex: 1,
                  overflowY: 'auto',
                  py: 2,
                  pr: 0.5,
                }}
              >
                {messages.length ? (
                  messages.map((item, index) => {
                    const fromAdmin =
                      item.is_admin == null
                        ? [false, 0, '0', 'false'].includes(item.is_me)
                        : ![false, 0, '0', 'false'].includes(item.is_admin)
                    return (
                      <Stack
                        key={item.id ?? index}
                        spacing={0.5}
                        sx={{
                          alignSelf: fromAdmin ? 'flex-start' : 'flex-end',
                          maxWidth: '90%',
                          alignItems: fromAdmin ? 'flex-start' : 'flex-end',
                        }}
                      >
                        <Typography variant="caption" color="text.secondary">
                          {fromAdmin ? '客服' : '我'} ·{' '}
                          {ticketDate(item.created_at)}
                        </Typography>
                        <Typography
                          variant="body2"
                          sx={(theme) => ({
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            lineHeight: 1.65,
                            px: 1.5,
                            py: 1.15,
                            borderRadius: fromAdmin
                              ? '4px 14px 14px 14px'
                              : '14px 4px 14px 14px',
                            bgcolor: fromAdmin
                              ? 'action.hover'
                              : alpha(theme.palette.primary.main, 0.12),
                          })}
                        >
                          {messageText(item)}
                        </Typography>
                      </Stack>
                    )
                  })
                ) : (
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ m: 'auto' }}
                  >
                    暂无对话内容
                  </Typography>
                )}
              </Stack>
              <Divider sx={{ mb: 1.75 }} />
              {selectedClosed || waiting ? (
                <Typography
                  color="text.secondary"
                  variant="body2"
                  align="center"
                >
                  {selectedClosed
                    ? '工单已关闭。如需帮助，请新建工单。'
                    : '请等待客服回复后再发送消息。'}
                </Typography>
              ) : (
                <Stack
                  direction="row"
                  spacing={1.25}
                  sx={{ alignItems: 'flex-end' }}
                >
                  <TextField
                    label="回复"
                    value={reply}
                    onChange={(event) => setReply(event.target.value)}
                    fullWidth
                    multiline
                    minRows={2}
                    maxRows={4}
                    size="small"
                  />
                  <Button
                    variant="contained"
                    startIcon={
                      replying ? (
                        <CircularProgress color="inherit" size={16} />
                      ) : (
                        <SendRounded />
                      )
                    }
                    disabled={replying || !reply.trim()}
                    onClick={() => void replyTicket()}
                    sx={{ flexShrink: 0 }}
                  >
                    发送
                  </Button>
                </Stack>
              )}
            </XboardPanel>
          )}
        </Box>
      </Stack>
    </XboardPage>
  )
}

export default TicketsPage
