import getSystem from '@/utils/get-system'
const OS = getSystem()

// default theme setting
export const defaultTheme = {
  primary_color: '#087F63',
  secondary_color: '#4572B0',
  primary_text: '#122945',
  secondary_text: '#576B82',
  info_color: '#2569AD',
  error_color: '#C13D40',
  warning_color: '#AF5C09',
  success_color: '#06943D',
  background_color: '#FFFFFF',
  font_family: `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", Roboto, "Helvetica Neue", Arial, sans-serif, "Apple Color Emoji"${
    OS === 'windows' ? ', twemoji mozilla' : ''
  }`,
}

// dark mode
export const defaultDarkTheme = {
  ...defaultTheme,
  primary_color: '#58DCB4',
  secondary_color: '#92B9F5',
  primary_text: '#FFFFFF',
  background_color: '#17273B',
  secondary_text: '#A6BBD3',
  info_color: '#83BCFA',
  error_color: '#FF453A',
  warning_color: '#F7B955',
  success_color: '#30D158',
}
