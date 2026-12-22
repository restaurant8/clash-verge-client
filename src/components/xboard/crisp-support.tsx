import { useEffect, useEffectEvent, useRef } from 'react'

import { useFloatingSupport } from '@/hooks/use-floating-support'
import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'
import {
  type Crisp,
  OPEN_CHAT,
  createSupportChat,
  supportProfile,
  supportSite,
} from '@/services/xboard/support'
import getSystem from '@/utils/get-system'

declare global {
  interface Window {
    $crisp?: Crisp
    CRISP_WEBSITE_ID?: string
  }
}

const SCRIPT_ID = 'muacloud-crisp-chat'
export const CrispSupport = () => {
  const { remote, session, userInfo, subscribeInfo, client, refreshing } =
    useXboard()
  const site = supportSite(remote)
  const [floatingSupport] = useFloatingSupport()
  const brand = remote.remoteConfig.APP_NAME?.trim()
  const appName = brand && !/x\s*board|xborad/i.test(brand) ? brand : 'MuaCloud'
  const system = getSystem()
  const chatRef = useRef<ReturnType<typeof createSupportChat> | null>(null)
  const revisionRef = useRef(0)
  const lastUpdateRef = useRef(0)

  // When a conversation begins after a long idle, refresh only the two account
  // reads. Chat must not download a new profile or interrupt a connection.
  const refreshDetails = useEffectEvent(async () => {
    if (!session || refreshing || Date.now() - lastUpdateRef.current < 60000)
      return
    const chat = chatRef.current
    if (!chat) return
    const revision = ++revisionRef.current
    const [user, subscription] = await Promise.all([
      client.userInfo(session.authData),
      client.getSubscribe(session.authData),
    ])
    if (revision !== revisionRef.current || chatRef.current !== chat) return
    chat.update(
      supportProfile(session.email, user, subscription, appName, system),
    )
    lastUpdateRef.current = Date.now()
  })

  useEffect(() => {
    if (!site) return
    // The widget has one site per page. Never send an account to a previous site.
    if (window.CRISP_WEBSITE_ID && window.CRISP_WEBSITE_ID !== site) return
    window.CRISP_WEBSITE_ID = site
    const chat = createSupportChat(
      () => (window.$crisp ??= []),
      () => {
        void refreshDetails().catch(() => {})
      },
    )
    chatRef.current = chat
    const stop = chat.listen()
    const loadScript = () => {
      if (document.getElementById(SCRIPT_ID)) return
      const script = document.createElement('script')
      script.id = SCRIPT_ID
      script.src = 'https://client.crisp.chat/l.js'
      script.async = true
      script.onerror = () => {
        script.remove()
      }
      document.head.appendChild(script)
    }
    const open = () => {
      if (!document.getElementById(SCRIPT_ID)) {
        showNotice.info('正在重新连接在线客服，如仍无法打开请提交工单')
        loadScript()
      }
      chat.open()
    }
    window.addEventListener(OPEN_CHAT, open)
    loadScript()
    return () => {
      chatRef.current = null
      window.removeEventListener(OPEN_CHAT, open)
      stop()
    }
  }, [site])

  useEffect(() => {
    chatRef.current?.setLauncherVisible(floatingSupport)
  }, [site, floatingSupport])

  useEffect(() => {
    if (!site || window.CRISP_WEBSITE_ID !== site) return
    revisionRef.current++
    lastUpdateRef.current = userInfo && subscribeInfo ? Date.now() : 0
    chatRef.current?.update(
      supportProfile(
        session?.email,
        session ? userInfo : undefined,
        session ? subscribeInfo : undefined,
        appName,
        system,
      ),
    )
  }, [appName, site, session, userInfo, subscribeInfo, system])
  return null
}
