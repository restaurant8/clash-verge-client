import AccountCircleOutlinedIcon from '@mui/icons-material/AccountCircleOutlined'
import AltRouteRoundedIcon from '@mui/icons-material/AltRouteRounded'
import CloudSyncRoundedIcon from '@mui/icons-material/CloudSyncRounded'
import EqualizerRoundedIcon from '@mui/icons-material/EqualizerRounded'
import HeadsetMicOutlinedIcon from '@mui/icons-material/HeadsetMicOutlined'
import HomeOutlinedIcon from '@mui/icons-material/HomeOutlined'
import LanguageOutlinedIcon from '@mui/icons-material/LanguageOutlined'
import LanRoundedIcon from '@mui/icons-material/LanRounded'
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined'
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined'
import ShoppingBagOutlinedIcon from '@mui/icons-material/ShoppingBagOutlined'

import ConnectionsPage from './connections'
import ProfilesPage from './profiles'
import ProxiesPage from './proxies'
import SettingsPage from './settings-entry'
import AccountPage from './xboard/account'
import ConnectPage from './xboard/connect'
import NodesPage from './xboard/nodes'
import OrdersPage from './xboard/orders'
import PlansPage from './xboard/plans'
import TicketsPage from './xboard/tickets'
import TrafficRecordsPage from './xboard/traffic-records'

export const navItems = [
  {
    label: '网络连接',
    path: '/',
    icon: [<HomeOutlinedIcon key="mui" />],
    Component: ConnectPage,
  },
  // 离线模式（本地订阅）专用页面：仅在未登录且开启离线模式时显示，见 _layout.tsx
  {
    label: '管理订阅',
    path: '/profiles',
    icon: [<CloudSyncRoundedIcon key="mui" />],
    Component: ProfilesPage,
  },
  {
    label: '选择节点',
    path: '/proxies',
    icon: [<LanRoundedIcon key="mui" />],
    Component: ProxiesPage,
  },
  {
    label: '选择线路',
    path: '/nodes',
    icon: [<AltRouteRoundedIcon key="mui" />],
    Component: NodesPage,
  },
  {
    label: '购买套餐',
    path: '/plans',
    icon: [<ShoppingBagOutlinedIcon key="mui" />],
    Component: PlansPage,
  },
  {
    label: '我的订单',
    path: '/orders',
    icon: [<ReceiptLongOutlinedIcon key="mui" />],
    Component: OrdersPage,
  },
  {
    label: '客服工单',
    path: '/tickets',
    icon: [<HeadsetMicOutlinedIcon key="mui" />],
    Component: TicketsPage,
  },
  {
    label: '流量记录',
    path: '/traffic-records',
    icon: [<EqualizerRoundedIcon key="mui" />],
    Component: TrafficRecordsPage,
  },
  {
    label: '连接详情',
    path: '/connections',
    icon: [<LanguageOutlinedIcon key="mui" />],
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
]
