export interface TunStatus {
  isAdminMode: boolean
  isServiceOk: boolean
  runningMode: string
}

export function tunAction(status: TunStatus) {
  if (
    status.isAdminMode ||
    (status.isServiceOk && status.runningMode === 'Service')
  )
    return 'ready'
  return status.isServiceOk ? 'restart' : 'install'
}

export type TunAction = ReturnType<typeof tunAction>
export type TunStep =
  | '检查服务'
  | '等待系统授权'
  | '切换网络服务'
  | '开启虚拟网卡'

// Re-check just before acting. An installation is allowed only if the user
// confirmed it, even if an existing service disappears during the dialog.
export async function prepareTun(
  approved: TunAction,
  tasks: {
    check: () => Promise<TunStatus>
    install: () => Promise<void>
    restart: () => Promise<void>
    enable: () => Promise<void>
    progress: (step: TunStep) => void
  },
) {
  tasks.progress('检查服务')
  const action = tunAction(await tasks.check())
  if (action === 'install') {
    if (approved !== 'install') return 'install'
    tasks.progress('等待系统授权')
    await tasks.install()
  }
  if (action !== 'ready') {
    tasks.progress('切换网络服务')
    await tasks.restart()
    if (tunAction(await tasks.check()) !== 'ready')
      throw new Error('网络服务未就绪')
  }
  tasks.progress('开启虚拟网卡')
  await tasks.enable()
  return 'ready'
}
