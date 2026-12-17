import type { XboardResolvedConfig } from './types'

export const getInviteCode = (codes: unknown) => {
  if (!Array.isArray(codes)) return ''
  for (const item of codes) {
    if (item?.status != null && String(item.status) !== '0') continue
    const code = typeof item === 'string' ? item : item?.code
    if (typeof code === 'string' && code.trim()) return code.trim()
  }
  return ''
}

// Match the Android client's domain priority. Never include credentials,
// configuration query parameters or a previous fragment in a shared URL.
export const buildInviteLink = (remote: XboardResolvedConfig, code: string) => {
  if (!code) return ''
  const { invite_domain, official_url, APP_URL } = remote.remoteConfig
  for (const raw of [
    invite_domain,
    official_url,
    APP_URL,
    remote.activeApiDomain,
  ]) {
    const domain = raw?.trim()
    if (!domain || /[\s\\]/.test(domain)) continue
    try {
      const url = new URL(domain.includes('://') ? domain : 'https://' + domain)
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password
      )
        continue
      const base = url.origin + url.pathname.replace(/\/+$/, '')
      return `${base}/#/register?code=${encodeURIComponent(code)}`
    } catch {
      // Try the next configured site.
    }
  }
  return ''
}
