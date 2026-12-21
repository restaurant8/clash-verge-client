import getSystem from '@/utils/get-system'
const OS = getSystem()

// default theme setting
export const defaultTheme = {
  primary_color: '#087961',
  secondary_color: '#9B611A',
  primary_text: '#172A2B',
  secondary_text: '#506367',
  info_color: '#087961',
  error_color: '#bf4149',
  warning_color: '#ab6315',
  success_color: '#16834d',
  background_color: '#f5f8f7',
  font_family: `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", Roboto, "Helvetica Neue", Arial, sans-serif, "Apple Color Emoji"${
    OS === 'windows' ? ', twemoji mozilla' : ''
  }`,
}

// dark mode
export const defaultDarkTheme = {
  ...defaultTheme,
  primary_color: '#64dabe',
  secondary_color: '#efba72',
  primary_text: '#edf5f4',
  background_color: '#1a2527',
  secondary_text: '#a3b5b9',
  info_color: '#64dabe',
  error_color: '#FF453A',
  warning_color: '#efba72',
  success_color: '#30D158',
}
