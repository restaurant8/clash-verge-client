import {
  CheckCircleOutlineRounded,
  ErrorOutlineRounded,
  HealthAndSafetyOutlined,
} from '@mui/icons-material'
import {
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Stack,
  Typography,
  CircularProgress,
  Alert,
} from '@mui/material'
import { invoke } from '@tauri-apps/api/core'
import { useLockFn } from 'ahooks'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { getBaseConfig, delayProxyByName } from 'tauri-plugin-mihomo-api'

import { useNodeGroups } from '@/hooks/use-node-groups'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useAppRefreshers } from '@/providers/app-data-context'
import { useDelayDisplay } from '@/providers/delay-display-context'
import { useXboard } from '@/providers/xboard-context'
import { startCore, getRunningMode } from '@/services/cmds'
import delayManager, { isDelayTimeout } from '@/services/delay'
import { accountMessages, accountState } from '@/services/xboard/account-state'

const DIAGNOSTIC_TIMEOUT = 5500
type Result = {
  name: string
  ok: boolean
  note: string | { delay: number; target: string }
}
export function NetworkDiagnostics() {
  const { latencyLabel } = useDelayDisplay()
  const {
    client,
    session,
    remote,
    subscribeInfo,
    servers,
    profileReady,
    refreshAccount,
    lastError,
  } = useXboard()
  const { group, mode } = useNodeGroups()
  const { indicator, configState, invalidateProxyState } = useSystemProxyState()
  const { refreshClashConfig, refreshProxy } = useAppRefreshers()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Result[]>([])
  const [message, setMessage] = useState('')
  const navigate = useNavigate()
  const run = useLockFn(async () => {
    if (!session) return
    setOpen(true)
    setBusy(true)
    setResults([])
    setMessage('')
    const check = async (
      name: string,
      test: () => Promise<Result['note']>,
      fallback: string,
    ) => {
      let timer = 0
      try {
        const note = await Promise.race([
          test(),
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(() => reject(), 9000)
          }),
        ])
        setResults((prev) => [...prev, { name, ok: true, note }])
      } catch {
        setResults((prev) => [...prev, { name, ok: false, note: fallback }])
      } finally {
        clearTimeout(timer)
      }
    }
    const state = accountState(subscribeInfo, servers.length)
    await Promise.all([
      check(
        '网络与域名解析',
        async () => {
          if (
            !navigator.onLine ||
            !(await invoke<boolean>('check_service_dns', {
              url: remote.activeApiDomain,
            }))
          )
            throw Error()
          return '服务域名解析正常'
        },
        '请检查网络或 DNS 设置',
      ),
      check(
        '登录与服务入口',
        async () => {
          await client.checkLogin(session.authData)
          return '账户验证成功'
        },
        '暂时无法验证登录，请稍后重试',
      ),
      check(
        '本地网络服务',
        async () => {
          await getBaseConfig()
          return '运行正常'
        },
        '本地服务未响应，可尝试修复',
      ),
      check(
        '订阅',
        async () => {
          if (lastError || !profileReady || state !== 'available') throw Error()
          return '已加载账户订阅'
        },
        lastError || accountMessages[state] || '请前往节点列表更新节点',
      ),
      check(
        '系统代理',
        async () => {
          if (indicator !== configState) throw Error()
          return indicator ? '已接管' : '已关闭'
        },
        '系统状态与设置不一致，请检查其他代理软件',
      ),
      check(
        '当前节点',
        async () => {
          if (!profileReady || !group?.now || mode === 'direct') throw Error()
          const { delay } = await delayProxyByName(
            group.now,
            group.testUrl || delayManager.getUrl(group.name),
            DIAGNOSTIC_TIMEOUT,
          )
          if (delay < 0 || isDelayTimeout(delay, DIAGNOSTIC_TIMEOUT))
            throw Error()
          const target =
            group.all.find((node) => node.name === group.now)?.now || group.now
          return { delay, target }
        },
        '未能通过线路测试，请选择其他节点',
      ),
    ])
    setBusy(false)
  })
  const repair = useLockFn(async () => {
    setBusy(true)
    try {
      if ((await getRunningMode()) === 'NotRunning') await startCore()
      const synced = await refreshAccount()
      const [core, nodes] = await Promise.all([
        refreshClashConfig(),
        refreshProxy(),
        invalidateProxyState(),
      ])
      setMessage(
        synced && core.isSuccess && nodes.isSuccess
          ? '已刷新网络服务和订阅，请重新检测。'
          : '部分项目未恢复，请重新检测或联系客服。',
      )
    } catch {
      setMessage('自动修复未完成，请检查网络后重试。')
    } finally {
      setBusy(false)
    }
  })
  return (
    <>
      <Button
        size="small"
        color="inherit"
        startIcon={<HealthAndSafetyOutlined />}
        onClick={() => void run()}
      >
        网络诊断
      </Button>
      <Dialog
        maxWidth="xs"
        fullWidth
        open={open}
        onClose={() => setOpen(false)}
      >
        <DialogTitle>
          网络诊断 {busy && <CircularProgress size={18} />}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            {results.map((r) => (
              <Stack
                key={r.name}
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center' }}
              >
                {r.ok ? (
                  <CheckCircleOutlineRounded color="success" />
                ) : (
                  <ErrorOutlineRounded color="warning" />
                )}
                <Typography variant="body2" sx={{ minWidth: 110 }}>
                  {r.name}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {typeof r.note === 'string'
                    ? r.note
                    : latencyLabel(
                        r.note.delay,
                        DIAGNOSTIC_TIMEOUT,
                        r.note.target,
                      )}
                </Typography>
              </Stack>
            ))}
            {message && <Alert severity="info">{message}</Alert>}
            <Typography variant="caption" color="text.secondary">
              一键修复会启动已停止的本地服务并重新同步订阅，保留系统代理开关和当前线路选择。
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>关闭</Button>
          <Button onClick={() => navigate('/nodes')}>换节点</Button>
          <Button disabled={busy} onClick={() => void run()}>
            重新检测
          </Button>
          <Button
            disabled={busy}
            variant="contained"
            onClick={() => void repair()}
          >
            一键修复
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
