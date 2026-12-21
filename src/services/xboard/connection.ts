import { getBaseConfig } from 'tauri-plugin-mihomo-api'

import { getSystemProxy, getAutotemProxy } from '@/services/cmds'
import { readCore } from '@/services/xboard/nodes'
import { readXboardSession } from '@/services/xboard/session'

export const AUTO_CONNECT_KEY = 'muacloud.auto-connect'
export const CONNECTED_AT_KEY = 'muacloud.connectedAt'

export async function enableIfFree(toggle: (value: boolean) => Promise<void>) {
  const session = readXboardSession()
  if (!session) return
  const [config, sys, pac] = await readCore(
    Promise.all([getBaseConfig(), getSystemProxy(), getAutotemProxy()]),
  )
  if (readXboardSession()?.authData !== session.authData) return
  if (!config || config.mode?.toLowerCase() === 'direct')
    throw new Error('请在连接设置中切换至规则或全局模式')
  if (sys.enable || pac.enable)
    throw new Error('系统代理已被占用，请先检查其他代理软件')
  await toggle(true)
}
