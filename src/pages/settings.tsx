import {
  Button,
  Divider,
  FormControlLabel,
  Stack,
  Tab,
  Tabs,
  Typography,
} from '@mui/material'
import { useState } from 'react'
import { useNavigate, useLocation } from 'react-router'

import { Switch } from '@/components/base'
import SettingClash from '@/components/setting/setting-clash'
import SettingSystem from '@/components/setting/setting-system'
import SettingVergeAdvanced from '@/components/setting/setting-verge-advanced'
import SettingVergeBasic from '@/components/setting/setting-verge-basic'
import { NetworkDiagnostics } from '@/components/xboard/network-diagnostics'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardPanel } from '@/components/xboard/xboard-primitives'
import { useFloatingSupport } from '@/hooks/use-floating-support'
import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'
import { AUTO_CONNECT_KEY } from '@/services/xboard/connection'
import { supportSite } from '@/services/xboard/support'
import { XBOARD_CHECK_UPDATE_EVENT } from '@/services/xboard/update'
import { version } from '@root/package.json'

function PreferenceSwitch({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <FormControlLabel
      disableTypography
      labelPlacement="start"
      sx={{ m: 0, gap: 2, justifyContent: 'space-between' }}
      control={
        <Switch checked={checked} onChange={(_, value) => onChange(value)} />
      }
      label={
        <Stack component="span" spacing={0.25}>
          <Typography component="span" variant="body1">
            {label}
          </Typography>
          <Typography component="span" variant="caption" color="text.secondary">
            {hint}
          </Typography>
        </Stack>
      }
    />
  )
}

const SettingPage = () => {
  const navigate = useNavigate()
  const { pathname, state } = useLocation()
  const { session, remote } = useXboard()
  const [floatingSupport, setFloatingSupport] = useFloatingSupport()
  const [selectedTab, setSelectedTab] = useState(
    pathname === '/advanced' ? 2 : 0,
  )
  const tab = state?.tunSetup ? 0 : selectedTab
  const [auto, setAuto] = useState(
    () => localStorage.getItem(AUTO_CONNECT_KEY) === '1',
  )
  const onError = (err: unknown) =>
    showNotice.error(err instanceof Error ? err.message : String(err))
  return (
    <XboardPage title="应用设置" action={session && <NetworkDiagnostics />}>
      <Stack spacing={2}>
        <Tabs
          value={tab}
          onChange={(_, next) => setSelectedTab(next)}
          variant="scrollable"
        >
          <Tab label="通用与网络" />
          <Tab label="外观与语言" />
          <Tab label="高级设置" />
          <Tab label="关于与更新" />
        </Tabs>
        {tab === 0 && (
          <>
            {session && (
              <XboardPanel
                title="常用设置"
                sx={{ px: 4.5, pb: 3 }}
                action={
                  <Button size="small" onClick={() => navigate('/account')}>
                    流量和到期提醒
                  </Button>
                }
              >
                <Stack spacing={1.5} divider={<Divider />}>
                  <PreferenceSwitch
                    label="启动后自动连接"
                    hint="下次启动时，账户与订阅验证通过后自动开启系统代理。发现其他代理时将跳过。"
                    checked={auto}
                    onChange={(value) => {
                      localStorage.setItem(AUTO_CONNECT_KEY, value ? '1' : '0')
                      setAuto(value)
                    }}
                  />
                  {supportSite(remote) && (
                    <PreferenceSwitch
                      label="显示悬浮客服"
                      hint="隐藏右下角的图标后，仍可从「客服中心」打开在线客服。"
                      checked={floatingSupport}
                      onChange={setFloatingSupport}
                    />
                  )}
                </Stack>
              </XboardPanel>
            )}
            <XboardPanel>
              <SettingSystem onError={onError} />
            </XboardPanel>
          </>
        )}
        {tab === 1 && (
          <XboardPanel>
            <SettingVergeBasic onError={onError} />
          </XboardPanel>
        )}
        {tab === 2 && (
          <>
            <XboardPanel>
              <SettingClash onError={onError} />
            </XboardPanel>
            <XboardPanel>
              <SettingVergeAdvanced onError={onError} />
            </XboardPanel>
          </>
        )}
        {tab === 3 && (
          <XboardPanel
            title="MuaCloud"
            action={
              <Button
                variant="outlined"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent(XBOARD_CHECK_UPDATE_EVENT),
                  )
                }
              >
                检查更新
              </Button>
            }
          >
            <Typography color="text.secondary">当前版本 v{version}</Typography>
          </XboardPanel>
        )}
      </Stack>
    </XboardPage>
  )
}
export default SettingPage
