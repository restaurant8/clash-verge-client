// Only used by desktop.test.mjs. No native runtime or network required.
export const showNotice = { success() {}, info() {} }
export const getCurrentWindow = () => {
  throw new Error('Window access outside the desktop runtime')
}
export const delayProxyByName = async () => ({ delay: 35 })
export const debugLog = () => {}
export const isTauriRuntime = () => true
export const mock = {}
export const xboardFetch = (url, options) => mock.fetch(url, options)
export const invoke = async (name, params) => {
  mock.calls.push([name, params])
  switch (name) {
    case 'open_web_url':
      return
    case 'get_proxy_view': {
      const providers = Object.fromEntries(
        Object.entries(mock.providers).map(([key, source]) => [
          key,
          Object.fromEntries(
            source.proxies.map((node) => [
              node.name,
              { ...node, provider: key },
            ]),
          ),
        ]),
      )
      return {
        proxies: mock.proxies,
        providers,
        order: mock.order ?? [],
        sources: mock.sources ?? {},
      }
    }
    case 'get_profiles':
      return mock.profiles
    case 'read_profile_file':
      return mock.previous
    case 'save_profile_file':
      return { status: mock.valid ? 'valid' : 'invalid' }
    case 'patch_profiles_config':
      return { status: 'valid' }
    case 'create_profile':
      return 'new-profile'
    case 'patch_profile':
      return
    default:
      throw Error('Unexpected command ' + name)
  }
}
export const getProxyProviders = async () => {
  mock.providerReads++
  return { providers: mock.providers }
}
