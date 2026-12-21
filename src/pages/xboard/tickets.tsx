import {
  AddRounded,
  OpenInNewRounded,
  PersonOutlineRounded,
  RefreshRounded,
  SendRounded,
  SupportAgentRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useMemo, useState, useRef } from 'react'

import { RecordEmpty, RecordStatus } from '@/components/xboard/record-feedback'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardEmpty } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { openWebUrl } from '@/services/cmds'
import { formatDateTime } from '@/services/xboard/format'
import { openOnlineSupport, supportSite } from '@/services/xboard/support'
import {
  messageIsMine,
  ticketState,
  waitingForSupport,
} from '@/services/xboard/ticket'
import type { XboardRecord } from '@/services/xboard/types'

import { getId, listFrom } from './utils'

const levelText = (level: unknown) => {
  const map: Record<string, string> = {
    '0': '低',
    '1': '普通',
    '2': '高',
  }
  return map[String(level ?? '1')] ?? '普通'
}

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
  const [subject, setSubject] = useState('')
  const [level, setLevel] = useState('1')
  const [message, setMessage] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [composing, setComposing] = useState(false)
  const [closeId, setCloseId] = useState('')
  const conversationRef = useRef<HTMLDivElement>(null)
  const [feedback, setFeedback] = useState('')
  const [feedbackType, setFeedbackType] = useState<
    'success' | 'error' | 'info'
  >('info')
  const [creating, setCreating] = useState(false)
  const [replying, setReplying] = useState(false)
  const [closing, setClosing] = useState(false)
  const [openingOfficial, setOpeningOfficial] = useState(false)
  const [refreshingTickets, setRefreshingTickets] = useState(false)

  useEffect(() => {
    void loadTickets().catch(() => {
      setFeedbackType('error')
      setFeedback('工单列表加载失败，请点击刷新')
    })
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
  const hasCrisp = Boolean(supportSite(remote))
  const fallbackOfficialUrl =
    normalizeUrl(remote.remoteConfig.official_url) ||
    normalizeUrl(remote.remoteConfig.APP_URL) ||
    remote.activeApiDomain

  useEffect(() => {
    if (selectedId)
      void loadTicketDetail(selectedId).catch(() => {
        setFeedbackType('error')
        setFeedback('暂时无法读取工单，请刷新后重试')
      })
  }, [loadTicketDetail, selectedId])

  const selectedTicket = useMemo(
    () => tickets.find((ticket) => String(getId(ticket)) === selectedId),
    [selectedId, tickets],
  )

  const messages: XboardRecord[] = listFrom(
    detail?.message ?? detail?.messages ?? detail,
  )
  const waiting = waitingForSupport(
    appConfig?.features?.ticket_must_wait_reply,
    detail,
    messages,
  )
  const reply = drafts[selectedId] ?? ''
  const selectedClosed =
    ticketState(selectedTicket) === '已关闭' || ticketState(detail) === '已关闭'
  useEffect(() => {
    const element = conversationRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [selectedId, messages.length])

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
      setSelectedIdOverride('')
      setSubject('')
      setMessage('')
      setFeedbackType('success')
      setFeedback('工单已提交')
      await loadTickets(true).catch(() => {
        setFeedbackType('info')
        setFeedback('工单已提交，请刷新列表查看')
      })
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
      if (waiting || selectedClosed) {
        throw new Error('请等待回复后再继续追加消息')
      }
      await client.replyTicket(session.authData, {
        id: selectedId,
        message: reply.trim(),
      })
      setDrafts((prev) => ({ ...prev, [selectedId]: '' }))
      setFeedbackType('success')
      setFeedback('回复已发送')
      await Promise.all([
        loadTickets(true),
        loadTicketDetail(selectedId, true),
      ]).catch(() => {
        setFeedbackType('info')
        setFeedback('回复已发送，请刷新工单查看')
      })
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
      await Promise.all([
        loadTickets(true),
        loadTicketDetail(selectedId, true),
      ]).catch(() => {
        setFeedbackType('info')
        setFeedback('工单已关闭，请刷新列表查看')
      })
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
      if (selectedId) await loadTicketDetail(selectedId, true)
      setFeedback('')
    } catch {
      setFeedbackType('error')
      setFeedback('工单刷新失败，请稍后重试')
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

  if (!session)
    return (
      <XboardPage title="客服中心">
        <XboardEmpty title="请先登录" description="登录后才能提交工单。" />
      </XboardPage>
    )
  const newTicket = (
    <Button
      variant="contained"
      startIcon={<AddRounded />}
      onClick={() => {
        setFeedback('')
        setComposing(true)
      }}
    >
      新建工单
    </Button>
  )
  const firstLoad = !resourceCache.tickets && !feedback
  const showRefresh = (
    <Tooltip title="刷新工单">
      <span>
        <IconButton
          size="small"
          aria-label="刷新工单"
          disabled={refreshingTickets || creating || replying || closing}
          onClick={() => void refreshTickets()}
        >
          {refreshingTickets ? (
            <CircularProgress size={17} />
          ) : (
            <RefreshRounded fontSize="small" />
          )}
        </IconButton>
      </span>
    </Tooltip>
  )
  return (
    <XboardPage
      title="客服中心"
      action={
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Button
            color="inherit"
            startIcon={
              openingOfficial ? (
                <CircularProgress size={15} />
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
          {!!tickets.length && newTicket}
        </Stack>
      }
    >
      <Stack spacing={1.5} sx={{ height: 'calc(100% - 58px)', minHeight: 390 }}>
        {feedback && !composing && (
          <Alert severity={feedbackType} onClose={() => setFeedback('')}>
            {feedback}
          </Alert>
        )}
        {firstLoad ? (
          <Box role="status" sx={{ p: 6, textAlign: 'center' }}>
            <CircularProgress size={24} />
          </Box>
        ) : !tickets.length ? (
          <RecordEmpty
            tickets
            action={
              <Stack direction="row" sx={{ alignItems: 'center' }} spacing={1}>
                {newTicket}
                {showRefresh}
              </Stack>
            }
          />
        ) : (
          <Box
            sx={{
              flex: 1,
              minHeight: 380,
              display: 'grid',
              gridTemplateColumns:
                'clamp(198px, 24vw, 306px) minmax(320px, 1fr)',
              border: '1px solid',
              borderColor: 'divider',
              borderRadius: 3,
              bgcolor: 'background.paper',
              overflow: 'hidden',
            }}
          >
            <Stack
              sx={{
                minHeight: 0,
                borderRight: '1px solid',
                borderColor: 'divider',
              }}
            >
              <Stack
                direction="row"
                sx={{ px: 2, py: 1.4, alignItems: 'center', gap: 1 }}
              >
                <Typography variant="subtitle1" sx={{ fontWeight: 650 }}>
                  我的工单
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ flex: 1 }}
                >
                  {tickets.length}
                </Typography>
                {showRefresh}
              </Stack>
              <Box sx={{ flex: 1, overflowY: 'auto', pb: 1, px: 1 }}>
                {tickets.map((t, index) => {
                  const id = String(getId(t))
                  const selected = id === selectedId
                  const state = ticketState(t)
                  return (
                    <ButtonBase
                      key={id}
                      aria-pressed={selected}
                      onClick={() => setSelectedIdOverride(id)}
                      sx={{
                        display: 'block',
                        textAlign: 'left',
                        width: '100%',
                        px: 1.5,
                        py: 1.55,
                        mb: 0.4,
                        borderRadius: 2,
                        bgcolor: selected ? 'action.selected' : undefined,
                        '&:hover': {
                          bgcolor: selected
                            ? 'action.selected'
                            : 'action.hover',
                        },
                      }}
                    >
                      <Stack
                        direction="row"
                        sx={{
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <RecordStatus
                          label={state}
                          tone={
                            state === '客服已回复'
                              ? 'primary.main'
                              : state === '等待回复'
                                ? 'warning.main'
                                : undefined
                          }
                        />
                        <Typography variant="caption" color="text.secondary">
                          {ticketDate(t.updated_at ?? t.created_at).slice(
                            5,
                            10,
                          )}
                        </Typography>
                      </Stack>
                      <Typography
                        title={ticketTitle(t, index)}
                        noWrap
                        sx={{
                          my: 0.6,
                          fontWeight: selected ? 650 : 550,
                          fontSize: 14,
                        }}
                      >
                        {ticketTitle(t, index)}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        #{id} · {levelText(t.level)}优先级
                      </Typography>
                    </ButtonBase>
                  )
                })}
              </Box>
            </Stack>
            <Stack sx={{ minWidth: 0, minHeight: 0 }}>
              <Stack
                direction="row"
                sx={{
                  px: 2.5,
                  py: 2,
                  alignItems: 'center',
                  gap: 1,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                }}
              >
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography
                    variant="subtitle1"
                    sx={{ fontWeight: 650, overflowWrap: 'anywhere' }}
                  >
                    {ticketTitle(selectedTicket, 0)}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    工单 #{selectedId} ·{' '}
                    {ticketDate(selectedTicket?.created_at)} 提交
                  </Typography>
                </Box>
                {!selectedClosed && (
                  <Button
                    size="small"
                    color="inherit"
                    disabled={replying || closing}
                    onClick={() => setCloseId(selectedId)}
                  >
                    关闭工单
                  </Button>
                )}
              </Stack>
              <Stack
                ref={conversationRef}
                role="log"
                aria-label="对话记录"
                spacing={2.25}
                sx={{ minHeight: 0, flex: 1, overflow: 'auto', px: 2.5, py: 2 }}
              >
                {!detail && !feedback ? (
                  <CircularProgress size={20} sx={{ m: 'auto' }} />
                ) : messages.length ? (
                  messages.map((item, index) => {
                    const mine = messageIsMine(item)
                    return (
                      <Stack
                        key={item.id ?? index}
                        direction={mine ? 'row-reverse' : 'row'}
                        sx={{ alignItems: 'flex-start', gap: 1 }}
                      >
                        <Box
                          sx={{
                            flex: '0 0 29px',
                            height: 29,
                            borderRadius: '50%',
                            display: 'grid',
                            placeItems: 'center',
                            bgcolor: mine ? 'action.hover' : 'action.selected',
                            color: mine ? 'text.secondary' : 'primary.main',
                          }}
                        >
                          {mine ? (
                            <PersonOutlineRounded sx={{ fontSize: 19 }} />
                          ) : (
                            <SupportAgentRounded sx={{ fontSize: 18 }} />
                          )}
                        </Box>
                        <Stack
                          sx={{
                            maxWidth: '82%',
                            minWidth: 0,
                            alignItems: mine ? 'flex-end' : 'flex-start',
                            gap: 0.5,
                          }}
                        >
                          <Typography variant="caption" color="text.secondary">
                            {mine ? '我' : '客服'} ·{' '}
                            {ticketDate(item.created_at)}
                          </Typography>
                          <Typography
                            variant="body2"
                            sx={{
                              py: 1.15,
                              px: 1.55,
                              borderRadius: mine
                                ? '12px 2px 12px 12px'
                                : '2px 12px 12px 12px',
                              userSelect: 'text',
                              overflowWrap: 'anywhere',
                              whiteSpace: 'pre-wrap',
                              bgcolor: mine
                                ? 'action.selected'
                                : 'action.hover',
                              lineHeight: 1.75,
                            }}
                          >
                            {messageText(item)}
                          </Typography>
                        </Stack>
                      </Stack>
                    )
                  })
                ) : (
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ m: 'auto' }}
                  >
                    {detail ? '暂无对话内容' : '请刷新工单后重试'}
                  </Typography>
                )}
              </Stack>
              <Box
                sx={{ borderTop: '1px solid', borderColor: 'divider', p: 2 }}
              >
                {selectedClosed || waiting ? (
                  <Typography
                    variant="body2"
                    align="center"
                    color="text.secondary"
                  >
                    {selectedClosed
                      ? '此工单已关闭，仍可查看历史消息'
                      : '客服回复后即可继续留言'}
                  </Typography>
                ) : (
                  <Stack
                    direction="row"
                    spacing={1.2}
                    sx={{ alignItems: 'flex-end' }}
                  >
                    <TextField
                      multiline
                      size="small"
                      fullWidth
                      maxRows={4}
                      disabled={replying || closing || !detail}
                      placeholder="输入回复内容…"
                      value={reply}
                      slotProps={{ htmlInput: { 'aria-label': '回复内容' } }}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [selectedId]: e.target.value,
                        }))
                      }
                    />
                    <Button
                      variant="contained"
                      startIcon={
                        replying ? (
                          <CircularProgress size={14} color="inherit" />
                        ) : (
                          <SendRounded />
                        )
                      }
                      disabled={replying || closing || !reply.trim() || !detail}
                      onClick={() => void replyTicket()}
                    >
                      回复
                    </Button>
                  </Stack>
                )}
              </Box>
            </Stack>
          </Box>
        )}
      </Stack>
      <Dialog
        open={composing}
        fullWidth
        maxWidth="sm"
        onClose={() => {
          if (!creating) setComposing(false)
        }}
      >
        <DialogTitle>新建工单</DialogTitle>
        <DialogContent>
          <Stack spacing={2.25} sx={{ pt: 1 }}>
            {feedback && <Alert severity={feedbackType}>{feedback}</Alert>}
            <Stack direction="row" spacing={1.5}>
              <TextField
                fullWidth
                label="主题"
                value={subject}
                disabled={creating}
                onChange={(e) => setSubject(e.target.value)}
              />
              <TextField
                select
                label="优先级"
                value={level}
                disabled={creating}
                sx={{ minWidth: 116 }}
                onChange={(e) => setLevel(e.target.value)}
              >
                <MenuItem value="0">低</MenuItem>
                <MenuItem value="1">普通</MenuItem>
                <MenuItem value="2">高</MenuItem>
              </TextField>
            </Stack>
            <TextField
              label="问题描述"
              multiline
              minRows={5}
              maxRows={10}
              fullWidth
              value={message}
              disabled={creating}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="请描述出现问题的时间、设备和操作步骤。"
              helperText="请勿填写密码或订阅链接。"
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button
            color="inherit"
            disabled={creating}
            onClick={() => setComposing(false)}
          >
            取消
          </Button>
          <Button
            variant="contained"
            disabled={creating || !subject.trim() || !message.trim()}
            onClick={() => void createTicket()}
            startIcon={
              creating ? (
                <CircularProgress size={14} color="inherit" />
              ) : undefined
            }
          >
            提交工单
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={!!closeId}
        onClose={() => setCloseId('')}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>关闭工单 #{closeId}？</DialogTitle>
        <DialogContent>
          关闭后可以查看记录，但无法再向这条工单追加回复。
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={() => setCloseId('')}>
            继续沟通
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={!!closing || closeId !== selectedId}
            onClick={() => {
              setCloseId('')
              void closeTicket()
            }}
          >
            确认关闭
          </Button>
        </DialogActions>
      </Dialog>
    </XboardPage>
  )
}
export default TicketsPage
