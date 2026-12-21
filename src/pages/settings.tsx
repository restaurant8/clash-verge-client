import {
  Button,
  FormControlLabel,
  Stack,
  Switch,
  Tab,
  Tabs,
  Typography,
} from '@mui/material'
import { useState } from 'react'
import { useNavigate, useLocation } from 'react-router'

import SettingClash from '@/components/setting/setting-clash'
import SettingSystem from '@/components/setting/setting-system'
import SettingVergeAdvanced from '@/components/setting/setting-verge-advanced'
import SettingVergeBasic from '@/components/setting/setting-verge-basic'
import { NetworkDiagnostics } from '@/components/xboard/network-diagnostics'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardPanel } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'
import { AUTO_CONNECT_KEY } from '@/services/xboard/connection'
import { XBOARD_CHECK_UPDATE_EVENT } from '@/services/xboard/update'
import { version } from '@root/package.json'

const SettingPage = () => {
  const navigate = useNavigate()
  const { pathname, state } = useLocation()
  const { session } = useXboard()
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
              <XboardPanel>
                <Stack
                  direction="row"
                  sx={{ alignItems: 'center', justifyContent: 'space-between' }}
                >
                  <FormControlLabel
                    label="启动后自动连接"
                    control={
                      <Switch
                        checked={auto}
                        onChange={(_, value) => {
                          localStorage.setItem(
                            AUTO_CONNECT_KEY,
                            value ? '1' : '0',
                          )
                          setAuto(value)
                        }}
                      />
                    }
                  />
                  <Button onClick={() => navigate('/account')}>
                    流量和到期提醒
                  </Button>
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  下次启动时，账户与订阅验证通过后自动开启系统代理。发现其他代理时将跳过。
                </Typography>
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
