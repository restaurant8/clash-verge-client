// Apply a mode change in one request. When the other mode is already off,
// avoid reloading the core or changing another app's system proxy settings.
export function proxyTogglePatch(
  mode: 'system' | 'tun',
  enabled: boolean,
  otherEnabled: boolean,
): Partial<IVergeConfig> {
  if (mode === 'system') {
    return {
      enable_system_proxy: enabled,
      ...(enabled && otherEnabled ? { enable_tun_mode: false } : {}),
    }
  }
  return {
    enable_tun_mode: enabled,
    ...(enabled && otherEnabled ? { enable_system_proxy: false } : {}),
  }
}
