import { useLocalStorageState } from 'ahooks'

export const useFloatingSupport = () =>
  useLocalStorageState<boolean>('muacloud.show-floating-support', {
    defaultValue: true,
    listenStorageChange: true,
  })
