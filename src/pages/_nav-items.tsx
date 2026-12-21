import AccountCircleOutlinedIcon from '@mui/icons-material/AccountCircleOutlined'
import BarChartOutlinedIcon from '@mui/icons-material/BarChartOutlined'
import CloudSyncOutlinedIcon from '@mui/icons-material/CloudSyncOutlined'
import HomeOutlinedIcon from '@mui/icons-material/HomeOutlined'
import LanOutlinedIcon from '@mui/icons-material/LanOutlined'
import LayersOutlinedIcon from '@mui/icons-material/LayersOutlined'
import PublicOutlinedIcon from '@mui/icons-material/PublicOutlined'
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined'
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined'
import SupportAgentOutlinedIcon from '@mui/icons-material/SupportAgentOutlined'
import SwapHorizRoundedIcon from '@mui/icons-material/SwapHorizRounded'

import ConnectionsPage from './connections'
import ProfilesPage from './profiles'
import ProxiesPage from './proxies'
import SettingsPage from './settings-entry'
import AccountPage from './xboard/account'
import AdvancedSettingsPage from './xboard/advanced-entry'
import ConnectPage from './xboard/connect'
import NodesPage from './xboard/nodes'
import OrdersPage from './xboard/orders'
import PlansPage from './xboard/plans'
import TicketsPage from './xboard/tickets'
import TrafficRecordsPage from './xboard/traffic-records'

export const navItems = [
  {
    label: '连接首页',
    path: '/',
    icon: [<HomeOutlinedIcon key="mui" />],
    Component: ConnectPage,
  },
  // 离线模式（本地订阅）专用页面：仅在未登录且开启离线模式时显示，见 _layout.tsx
  {
    label: '订阅管理',
    path: '/profiles',
    icon: [<CloudSyncOutlinedIcon key="mui" />],
    Component: ProfilesPage,
  },
  {
    label: '代理设置',
    path: '/proxies',
    icon: [<LanOutlinedIcon key="mui" />],
    Component: ProxiesPage,
  },
  {
    label: '节点列表',
    path: '/nodes',
    icon: [<PublicOutlinedIcon key="mui" />],
    Component: NodesPage,
  },
  {
    label: '套餐中心',
    path: '/plans',
    icon: [<LayersOutlinedIcon key="mui" />],
    Component: PlansPage,
  },
  {
    label: '我的订单',
    path: '/orders',
    icon: [<ReceiptLongOutlinedIcon key="mui" />],
    Component: OrdersPage,
  },
  {
    label: '客服中心',
    path: '/tickets',
    icon: [<SupportAgentOutlinedIcon key="mui" />],
    Component: TicketsPage,
  },
  {
    label: '流量记录',
    path: '/traffic-records',
    icon: [<BarChartOutlinedIcon key="mui" />],
    Component: TrafficRecordsPage,
  },
  {
    label: '实时连接',
    path: '/connections',
    icon: [<SwapHorizRoundedIcon key="mui" />],
    Component: ConnectionsPage,
  },
  {
    label: '我的账户',
    path: '/account',
    icon: [<AccountCircleOutlinedIcon key="mui" />],
    Component: AccountPage,
  },
  {
    label: '应用设置',
    path: '/settings',
    icon: [<SettingsOutlinedIcon key="mui" />],
    Component: SettingsPage,
  },
  {
    label: '高级设置',
    path: '/advanced',
    icon: [<SettingsOutlinedIcon key="mui" />],
    Component: AdvancedSettingsPage,
  },
]
