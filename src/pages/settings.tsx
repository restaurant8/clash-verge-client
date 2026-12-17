import {
  LanOutlined,
  PaletteOutlined,
  SettingsSuggestOutlined,
  TuneRounded,
} from '@mui/icons-material'
import { alpha, Box, Tab, Tabs } from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseErrorBoundary } from '@/components/base'
import SettingClash from '@/components/setting/setting-clash'
import SettingSystem from '@/components/setting/setting-system'
import SettingVergeAdvanced from '@/components/setting/setting-verge-advanced'
import SettingVergeBasic from '@/components/setting/setting-verge-basic'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardPanel } from '@/components/xboard/xboard-primitives'
import { showNotice } from '@/services/notice-service'

const groups = [
  {
    id: 'system',
    name: '常用',
    title: 'settings.sections.system.title',
    icon: TuneRounded,
    component: SettingSystem,
  },
  {
    id: 'network',
    name: '网络',
    title: 'settings.sections.clash.title',
    icon: LanOutlined,
    component: SettingClash,
  },
  {
    id: 'appearance',
    name: '外观',
    title: 'settings.components.verge.basic.title',
    icon: PaletteOutlined,
    component: SettingVergeBasic,
  },
  {
    id: 'advanced',
    name: '高级',
    title: 'settings.components.verge.advanced.title',
    icon: SettingsSuggestOutlined,
    component: SettingVergeAdvanced,
  },
] as const

const onError = (error: Error) => showNotice.error(error)

const SettingPage = () => {
  const { t, i18n } = useTranslation()
  const [active, setActive] = useState<string>(groups[0].id)
  const chinese = (i18n.resolvedLanguage ?? i18n.language).startsWith('zh')
  const title = t('settings.page.title')

  return (
    <BaseErrorBoundary>
      <XboardPage title={title}>
        <XboardPanel sx={{ p: 0 }}>
          <Tabs
            value={active}
            onChange={(_, id: string) => setActive(id)}
            variant="fullWidth"
            aria-label={title}
            sx={(theme) => ({
              p: 0.75,
              minHeight: 42,
              borderBottom: '1px solid var(--panel-border-color)',
              '& .MuiTabs-indicator': { display: 'none' },
              '& .MuiTab-root': {
                minWidth: 0,
                minHeight: 42,
                p: 1,
                borderRadius: '10px',
                textTransform: 'none',
                fontSize: 14,
                fontWeight: 600,
                '&:hover': { bgcolor: 'action.hover' },
                '&.Mui-selected': {
                  bgcolor: alpha(theme.palette.primary.main, 0.1),
                  color: 'primary.main',
                },
              },
            })}
          >
            {groups.map(({ id, name, title, icon: Icon }) => (
              <Tab
                key={id}
                value={id}
                id={`settings-tab-${id}`}
                aria-controls={`settings-panel-${id}`}
                label={chinese ? name : t(title)}
                icon={<Icon fontSize="small" />}
                iconPosition="start"
              />
            ))}
          </Tabs>
          {groups.map(({ id, component: Panel }) => (
            <Box
              key={id}
              role="tabpanel"
              id={`settings-panel-${id}`}
              aria-labelledby={`settings-tab-${id}`}
              hidden={active !== id}
              sx={{
                px: 1,
                pb: 0.5,
                '& > .MuiList-root > .MuiListSubheader-root': {
                  lineHeight: '44px',
                  fontSize: 15,
                },
                '& .MuiListItem-root': {
                  minHeight: 50,
                  '& + .MuiListItem-root': {
                    borderTop: '1px solid var(--divider-color)',
                  },
                },
                '& .MuiListItemButton-root': {
                  minHeight: 49,
                  borderRadius: '10px',
                },
              }}
            >
              <Panel onError={onError} />
            </Box>
          ))}
        </XboardPanel>
      </XboardPage>
    </BaseErrorBoundary>
  )
}

export default SettingPage
