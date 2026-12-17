import {
  CloseRounded,
  CloudSyncRounded,
  DnsOutlined,
  EmailRounded,
  LoginRounded,
  RouterOutlined,
  WifiOffRounded,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  FormControlLabel,
  Grid,
  IconButton,
  MenuItem,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useLockFn } from 'ahooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import brandLogo from '@/assets/image/muacloud-icon.png'
import { ClashModeCard } from '@/components/home/clash-mode-card'
import { EnhancedCard } from '@/components/home/enhanced-card'
import { ProxyTunCard } from '@/components/home/proxy-tun-card'
import { XboardPage } from '@/components/xboard/xboard-page'
import { XboardActionButton } from '@/components/xboard/xboard-primitives'
import { useXboard } from '@/providers/xboard-context'
import { showNotice } from '@/services/notice-service'
import {
  clearRememberedLogin,
  readRememberedLogin,
  saveRememberedLogin,
  supportsRememberedLogin,
} from '@/services/xboard/remembered-login'
import type {
  XboardRecord,
  XboardResolvedConfig,
} from '@/services/xboard/types'
import { isTauriRuntime } from '@/utils/tauri'

import HomeDashboard from './home-dashboard'

type LoginMode = 'login' | 'register' | 'forgot'

const hasValue = (value: unknown) =>
  value !== undefined && value !== null && value !== ''

const firstValue = (...values: unknown[]) => values.find(hasValue)

const asRecord = (value: unknown): XboardRecord =>
  value && typeof value === 'object' ? (value as XboardRecord) : {}

const boolFrom = (value: unknown, fallback = false) => {
  if (!hasValue(value)) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0

  const normalized = String(value).trim().toLowerCase()
  if (['1', 'true', 'yes', 'on', 'enabled', 'enable'].includes(normalized)) {
    return true
  }
  if (['0', 'false', 'no', 'off', 'disabled', 'disable'].includes(normalized)) {
    return false
  }
  return fallback
}

const enabledFrom = (value: unknown, fallback = true) =>
  hasValue(value) ? boolFrom(value, fallback) : fallback

const cleanDisplayText = (value: unknown, fallback: string) => {
  const text = String(value ?? '').trim()
  if (!text || /x\s*board|xborad/i.test(text)) return fallback
  return text
}

const normalizeStringList = (value: unknown) => {
  const values = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[,\s;，、|]+/)

  return values
    .flatMap((item) =>
      Array.isArray(item) ? item : String(item ?? '').split(/[,\s;，、|]+/),
    )
    .map((item) => String(item).trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean)
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const emailDomain = (value: string) =>
  value.trim().toLowerCase().split('@').pop() ?? ''

const formatSuffixes = (suffixes: string[]) => {
  const preview = suffixes.slice(0, 4).join('、')
  return suffixes.length > 4 ? `${preview} 等` : preview
}

const validateEmailAddress = (
  value: string,
  settings: ReturnType<typeof getAuthSettings>,
  enforceRegisterRules = false,
) => {
  const normalized = value.trim()
  if (!normalized) return '请先填写邮箱'
  if (!EMAIL_PATTERN.test(normalized)) return '邮箱格式不正确'

  const domain = emailDomain(normalized)
  const localPart = normalized.split('@')[0]?.toLowerCase() ?? ''

  if (
    enforceRegisterRules &&
    settings.blockGmailAlias &&
    ['gmail.com', 'googlemail.com'].includes(domain) &&
    (localPart.includes('+') || localPart.includes('.'))
  ) {
    return '当前不支持 Gmail 多别名注册'
  }

  if (
    enforceRegisterRules &&
    settings.blockedEmailSuffixes.some(
      (suffix) => domain === suffix || domain.endsWith(`.${suffix}`),
    )
  ) {
    return '该邮箱后缀暂不支持'
  }

  if (
    enforceRegisterRules &&
    settings.allowedEmailSuffixes.length &&
    !settings.allowedEmailSuffixes.some(
      (suffix) => domain === suffix || domain.endsWith(`.${suffix}`),
    )
  ) {
    return `邮箱后缀需为：${formatSuffixes(settings.allowedEmailSuffixes)}`
  }

  if (enforceRegisterRules && settings.emailPattern) {
    try {
      const pattern = new RegExp(settings.emailPattern)
      if (!pattern.test(normalized)) return '邮箱格式不符合当前注册规则'
    } catch {
      return ''
    }
  }

  return ''
}

const loadedScripts = new Map<string, Promise<void>>()

const loadExternalScript = (id: string, src: string) => {
  if (loadedScripts.has(id)) return loadedScripts.get(id)!

  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(id) as HTMLScriptElement | null
    if (existing?.dataset.loaded === 'true') {
      resolve()
      return
    }

    const script = existing ?? document.createElement('script')
    script.id = id
    script.src = src
    script.async = true
    script.defer = true
    script.onload = () => {
      script.dataset.loaded = 'true'
      resolve()
    }
    script.onerror = () => reject(new Error('人机验证加载失败，请稍后重试'))
    if (!existing) document.head.appendChild(script)
  })

  loadedScripts.set(id, promise)
  return promise
}

const getCaptchaSiteKey = (settings: ReturnType<typeof getAuthSettings>) => {
  if (settings.captchaType === 'turnstile') return settings.turnstileSiteKey
  if (settings.captchaType === 'recaptcha-v3')
    return settings.recaptchaV3SiteKey
  return settings.recaptchaSiteKey
}

const captchaPayload = (
  settings: ReturnType<typeof getAuthSettings>,
  token: string,
) => {
  if (!settings.captchaEnabled || !token) return {}
  if (settings.captchaType === 'turnstile') return { turnstile_token: token }
  if (settings.captchaType === 'recaptcha-v3') {
    return { recaptcha_v3_token: token }
  }
  return { recaptcha_data: token }
}

const responseMessage = (value: unknown, fallback: string) =>
  cleanDisplayText(asRecord(value).message, fallback)

const getAuthSettings = (remote: XboardResolvedConfig) => {
  const bootstrap = asRecord(remote.bootstrap)
  const guest = asRecord(bootstrap.guest_config)
  const features = asRecord(bootstrap.features)
  const publicUi = asRecord(bootstrap.public_ui_config)
  const security = asRecord(bootstrap.security_config)
  const ui = asRecord(bootstrap.ui_config)
  const auth = asRecord(
    firstValue(
      bootstrap.auth_config,
      bootstrap.auth,
      security.auth,
      publicUi.auth,
      ui.auth,
    ),
  )

  const stopRegister = firstValue(
    features.stop_register,
    features.disable_registration,
    publicUi.stop_register,
    publicUi.disable_registration,
    ui.stop_register,
    ui.disable_registration,
    security.stop_register,
    security.disable_registration,
    auth.stop_register,
    auth.disable_registration,
    guest.stop_register,
    guest.disable_registration,
  )
  const disableRegister = firstValue(
    stopRegister,
    features.disable_register,
    publicUi.disable_register,
    ui.disable_register,
    security.disable_register,
    auth.disable_register,
    guest.disable_register,
  )
  const registerEnabled = hasValue(disableRegister)
    ? !boolFrom(disableRegister)
    : enabledFrom(
        firstValue(
          features.enable_register,
          features.register,
          publicUi.enable_register,
          ui.enable_register,
          security.enable_register,
          auth.enable_register,
          guest.enable_register,
          guest.register_enable,
          guest.is_register,
        ),
        true,
      )

  const disableForgot = firstValue(
    features.disable_password_reset,
    features.disable_forget_password,
    publicUi.disable_password_reset,
    ui.disable_password_reset,
    security.disable_password_reset,
    auth.disable_password_reset,
    guest.disable_password_reset,
    guest.disable_forget_password,
  )
  const forgotEnabled = hasValue(disableForgot)
    ? !boolFrom(disableForgot)
    : enabledFrom(
        firstValue(
          features.enable_password_reset,
          features.enable_reset_password,
          features.enable_forget_password,
          publicUi.enable_password_reset,
          ui.enable_password_reset,
          security.enable_password_reset,
          auth.enable_password_reset,
          guest.enable_password_reset,
          guest.enable_reset_password,
          guest.enable_forget_password,
        ),
        true,
      )

  const allowedEmailSuffixes = normalizeStringList(
    firstValue(
      features.email_whitelist_suffix,
      features.email_whitelist,
      features.email_allow_suffix,
      publicUi.email_whitelist_suffix,
      publicUi.email_whitelist,
      ui.email_whitelist_suffix,
      ui.email_whitelist,
      security.email_whitelist_suffix,
      security.email_whitelist,
      auth.email_whitelist_suffix,
      auth.email_whitelist,
      guest.email_whitelist_suffix,
      guest.email_whitelist,
      guest.email_allow_suffix,
    ),
  )
  const blockedEmailSuffixes = normalizeStringList(
    firstValue(
      features.email_blacklist_suffix,
      features.email_blacklist,
      publicUi.email_blacklist_suffix,
      publicUi.email_blacklist,
      ui.email_blacklist_suffix,
      ui.email_blacklist,
      security.email_blacklist_suffix,
      security.email_blacklist,
      auth.email_blacklist_suffix,
      auth.email_blacklist,
      guest.email_blacklist_suffix,
      guest.email_blacklist,
    ),
  )

  const captchaType = String(
    firstValue(
      features.captcha_type,
      features.captcha_provider,
      publicUi.captcha_type,
      publicUi.captcha_provider,
      ui.captcha_type,
      ui.captcha_provider,
      security.captcha_type,
      security.captcha_provider,
      auth.captcha_type,
      auth.captcha_provider,
      guest.captcha_type,
      guest.captcha_provider,
      guest.is_recaptcha ? 'recaptcha' : '',
    ) ?? '',
  )
    .trim()
    .toLowerCase()
    .replaceAll('_', '-')

  return {
    registerEnabled,
    registerClosed: boolFrom(stopRegister),
    forgotEnabled,
    allowedEmailSuffixes,
    blockedEmailSuffixes,
    blockGmailAlias: boolFrom(
      firstValue(
        features.email_gmail_limit_enable,
        features.gmail_alias_limit,
        features.disable_gmail_alias,
        publicUi.email_gmail_limit_enable,
        publicUi.gmail_alias_limit,
        publicUi.disable_gmail_alias,
        ui.email_gmail_limit_enable,
        ui.gmail_alias_limit,
        ui.disable_gmail_alias,
        security.email_gmail_limit_enable,
        security.gmail_alias_limit,
        security.disable_gmail_alias,
        auth.email_gmail_limit_enable,
        auth.gmail_alias_limit,
        auth.disable_gmail_alias,
        guest.email_gmail_limit_enable,
        guest.gmail_alias_limit,
        guest.disable_gmail_alias,
      ),
    ),
    emailPattern: String(
      firstValue(
        features.email_pattern,
        features.email_regex,
        publicUi.email_pattern,
        publicUi.email_regex,
        ui.email_pattern,
        ui.email_regex,
        security.email_pattern,
        security.email_regex,
        auth.email_pattern,
        auth.email_regex,
        guest.email_pattern,
        guest.email_regex,
      ) ?? '',
    ).trim(),
    emailVerifyRequired: boolFrom(
      firstValue(
        features.email_verify,
        features.enable_email_verify,
        publicUi.email_verify,
        ui.email_verify,
        security.email_verify,
        security.is_email_verify,
        auth.email_verify,
        guest.email_verify,
        guest.enable_email_verify,
        guest.is_email_verify,
      ),
    ),
    inviteRequired: boolFrom(
      firstValue(
        features.invite_force,
        publicUi.invite_force,
        ui.invite_force,
        security.invite_force,
        security.is_invite_force,
        auth.invite_force,
        guest.invite_force,
        guest.is_invite_force,
      ),
    ),
    captchaEnabled: boolFrom(
      firstValue(
        features.captcha,
        features.enable_captcha,
        features.is_captcha,
        features.captcha_enable,
        features.enable_recaptcha,
        features.is_recaptcha,
        publicUi.captcha,
        publicUi.enable_captcha,
        publicUi.is_captcha,
        publicUi.captcha_enable,
        ui.captcha,
        ui.enable_captcha,
        ui.is_captcha,
        ui.captcha_enable,
        security.captcha,
        security.enable_captcha,
        security.is_captcha,
        security.captcha_enable,
        auth.captcha,
        auth.enable_captcha,
        auth.is_captcha,
        auth.captcha_enable,
        guest.captcha,
        guest.enable_captcha,
        guest.is_captcha,
        guest.captcha_enable,
        guest.enable_recaptcha,
        guest.is_recaptcha,
      ),
    ),
    captchaType: captchaType || 'recaptcha',
    recaptchaSiteKey: String(
      firstValue(
        features.recaptcha_site_key,
        features.captcha_site_key,
        features.site_key,
        publicUi.recaptcha_site_key,
        publicUi.captcha_site_key,
        publicUi.site_key,
        ui.recaptcha_site_key,
        ui.captcha_site_key,
        ui.site_key,
        security.recaptcha_site_key,
        security.captcha_site_key,
        security.site_key,
        auth.recaptcha_site_key,
        auth.captcha_site_key,
        auth.site_key,
        guest.recaptcha_site_key,
        guest.captcha_site_key,
        guest.site_key,
      ) ?? '',
    ),
    recaptchaV3SiteKey: String(
      firstValue(
        features.recaptcha_v3_site_key,
        features.recaptcha_v3_key,
        publicUi.recaptcha_v3_site_key,
        publicUi.recaptcha_v3_key,
        ui.recaptcha_v3_site_key,
        ui.recaptcha_v3_key,
        security.recaptcha_v3_site_key,
        security.recaptcha_v3_key,
        auth.recaptcha_v3_site_key,
        auth.recaptcha_v3_key,
        guest.recaptcha_v3_site_key,
        guest.recaptcha_v3_key,
      ) ?? '',
    ),
    turnstileSiteKey: String(
      firstValue(
        features.turnstile_site_key,
        features.turnstile_key,
        features.cf_turnstile_site_key,
        publicUi.turnstile_site_key,
        publicUi.turnstile_key,
        publicUi.cf_turnstile_site_key,
        ui.turnstile_site_key,
        ui.turnstile_key,
        ui.cf_turnstile_site_key,
        security.turnstile_site_key,
        security.turnstile_key,
        security.cf_turnstile_site_key,
        auth.turnstile_site_key,
        auth.turnstile_key,
        auth.cf_turnstile_site_key,
        guest.turnstile_site_key,
        guest.turnstile_key,
        guest.cf_turnstile_site_key,
      ) ?? '',
    ),
  }
}

const CaptchaControl = ({
  settings,
  resetKey,
  onTokenChange,
  onError,
}: {
  settings: ReturnType<typeof getAuthSettings>
  resetKey: number
  onTokenChange: (token: string) => void
  onError: (message: string) => void
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const widgetRef = useRef<string | number | null>(null)
  const siteKey = getCaptchaSiteKey(settings)

  useEffect(() => {
    if (resetKey < 0) return
    if (!settings.captchaEnabled || !siteKey) return

    let disposed = false
    const container = containerRef.current
    if (!container) return

    onTokenChange('')
    container.innerHTML = ''

    const renderCaptcha = async () => {
      try {
        if (settings.captchaType === 'turnstile') {
          await loadExternalScript(
            'cf-turnstile-api',
            'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
          )
          if (disposed) return
          widgetRef.current = (window as any).turnstile?.render(container, {
            sitekey: siteKey,
            callback: (token: string) => onTokenChange(token),
            'expired-callback': () => onTokenChange(''),
            'error-callback': () => onTokenChange(''),
          })
          return
        }

        if (settings.captchaType === 'recaptcha-v3') {
          await loadExternalScript(
            'google-recaptcha-v3-api',
            `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(siteKey)}`,
          )
          if (disposed) return
          ;(window as any).grecaptcha?.ready(() => {
            if (disposed) return
            ;(window as any).grecaptcha
              ?.execute(siteKey, { action: 'register' })
              .then((token: string) => {
                if (!disposed) onTokenChange(token)
              })
              .catch(() => {
                if (!disposed) onError('人机验证失败，请稍后重试')
              })
          })
          return
        }

        await loadExternalScript(
          'google-recaptcha-api',
          'https://www.google.com/recaptcha/api.js?render=explicit',
        )
        if (disposed) return
        widgetRef.current = (window as any).grecaptcha?.render(container, {
          sitekey: siteKey,
          callback: (token: string) => onTokenChange(token),
          'expired-callback': () => onTokenChange(''),
          'error-callback': () => onTokenChange(''),
        })
      } catch {
        if (!disposed) onError('人机验证加载失败，请稍后重试')
      }
    }

    void renderCaptcha()

    return () => {
      disposed = true
      if (settings.captchaType === 'turnstile' && widgetRef.current) {
        ;(window as any).turnstile?.remove?.(widgetRef.current)
      }
      if (settings.captchaType !== 'turnstile' && widgetRef.current !== null) {
        ;(window as any).grecaptcha?.reset?.(widgetRef.current)
      }
      container.innerHTML = ''
      widgetRef.current = null
    }
  }, [
    onError,
    onTokenChange,
    resetKey,
    settings.captchaEnabled,
    settings.captchaType,
    siteKey,
  ])

  if (!settings.captchaEnabled) return null

  if (!siteKey) {
    return (
      <Alert severity="warning">人机验证配置缺少站点密钥，请联系支持</Alert>
    )
  }

  return (
    <Box
      sx={{
        minHeight: settings.captchaType === 'recaptcha-v3' ? 42 : 74,
        display: 'grid',
        alignItems: 'center',
        border: '1px solid',
        borderColor: '#dbe7e2',
        borderRadius: 1,
        px: 1,
        py: 1,
        bgcolor: '#eeeeee',
      }}
    >
      {settings.captchaType === 'recaptcha-v3' && (
        <Typography variant="caption" color="text.secondary">
          正在准备人机验证
        </Typography>
      )}
      <Box ref={containerRef} />
    </Box>
  )
}

const AuthPanel = () => {
  const {
    client,
    login,
    register,
    remote,
    refreshing,
    refreshRemoteConfig,
    enterOfflineMode,
  } = useXboard()
  const fieldsRef = useRef<HTMLDivElement | null>(null)
  const [mode, setMode] = useState<LoginMode>('login')
  const [email, setEmail] = useState('')
  const [registerEmailLocal, setRegisterEmailLocal] = useState('')
  const [registerEmailSuffix, setRegisterEmailSuffix] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [emailCode, setEmailCode] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [sendingCode, setSendingCode] = useState(false)
  const loginEditedRef = useRef(false)
  const canRemember = supportsRememberedLogin()
  const [rememberPassword, setRememberPassword] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [loadingRemembered, setLoadingRemembered] = useState(true)
  const [verificationSent, setVerificationSent] = useState(false)
  const [captchaToken, setCaptchaToken] = useState('')
  const [captchaResetKey, setCaptchaResetKey] = useState(0)

  const authSettings = useMemo(() => getAuthSettings(remote), [remote])
  const registerEmailSuffixOptions = authSettings.allowedEmailSuffixes
  const registerEmailSuffixValue =
    registerEmailSuffixOptions.find(
      (suffix) => suffix === registerEmailSuffix,
    ) ??
    registerEmailSuffixOptions[0] ??
    ''
  const usesRegisterEmailSuffixSelect =
    mode === 'register' && registerEmailSuffixOptions.length > 0
  const registerEmailCandidate =
    usesRegisterEmailSuffixSelect &&
    registerEmailLocal.trim() &&
    registerEmailSuffixValue
      ? `${registerEmailLocal.trim()}@${registerEmailSuffixValue}`
      : ''
  const emailCandidate = usesRegisterEmailSuffixSelect
    ? registerEmailCandidate
    : email
  const normalizedEmail = emailCandidate.trim()
  const enforceRegisterEmailRules = mode === 'register'
  const normalizedEmailCode = emailCode.trim()
  const emailValidationMessage = useMemo(
    () =>
      normalizedEmail
        ? validateEmailAddress(
            normalizedEmail,
            authSettings,
            enforceRegisterEmailRules,
          )
        : '',
    [authSettings, enforceRegisterEmailRules, normalizedEmail],
  )
  const passwordValidationMessage =
    mode !== 'login' && password && password.length < 8 ? '密码至少 8 位' : ''
  const needsEmailCode =
    mode === 'forgot' ||
    (mode === 'register' && authSettings.emailVerifyRequired)
  const emailCodeValidationMessage =
    needsEmailCode && emailCode && !/^\d{6}$/.test(normalizedEmailCode)
      ? '验证码为 6 位数字'
      : ''
  const modeDisabled =
    (mode === 'register' && !authSettings.registerEnabled) ||
    (mode === 'forgot' && !authSettings.forgotEnabled)
  const captchaVisible = mode !== 'login' && authSettings.captchaEnabled
  const captchaRequiredForCode = needsEmailCode && captchaVisible
  const captchaRequiredForSubmit = mode === 'register' && captchaVisible
  const canSubmit =
    Boolean(normalizedEmail && password) &&
    !emailValidationMessage &&
    !passwordValidationMessage &&
    !emailCodeValidationMessage &&
    (!needsEmailCode || Boolean(normalizedEmailCode)) &&
    (mode !== 'register' ||
      !authSettings.inviteRequired ||
      Boolean(inviteCode)) &&
    (!captchaRequiredForSubmit || Boolean(captchaToken)) &&
    !modeDisabled &&
    !refreshing &&
    !submitting
  // The native window is sized once by Layout. Late captcha/validation content
  // must stay inside the scrolling field area, above the fixed action row.
  useEffect(() => {
    fieldsRef.current?.scrollTo({ top: 0 })
  }, [mode, error, success])

  useEffect(() => {
    let disposed = false

    const restoreRememberedLogin = async () => {
      const remembered = await readRememberedLogin()
      if (disposed) return

      if (remembered && !loginEditedRef.current) {
        setEmail(remembered.email)
        setPassword(remembered.password)
        setRememberPassword(true)
      }
      setLoadingRemembered(false)
    }

    void restoreRememberedLogin().catch(() => {
      if (!disposed) {
        setLoadingRemembered(false)
        showNotice.info('无法读取系统保存的登录信息，请手动输入。')
      }
    })

    return () => {
      disposed = true
    }
  }, [])

  const sendVerificationCode = useLockFn(async () => {
    setError('')
    setSuccess('')

    const emailProblem = validateEmailAddress(
      normalizedEmail,
      authSettings,
      enforceRegisterEmailRules,
    )
    if (emailProblem) {
      setError(emailProblem)
      return
    }
    if (captchaRequiredForCode && !getCaptchaSiteKey(authSettings)) {
      setError('暂时无法完成安全验证，请联系客服')
      return
    }
    if (captchaRequiredForCode && !captchaToken) {
      setError('请先完成人机验证')
      return
    }

    setSendingCode(true)
    try {
      const response = await client.sendEmailVerify({
        email: normalizedEmail,
        ...captchaPayload(authSettings, captchaToken),
      })
      setVerificationSent(true)
      setSuccess(responseMessage(response, '验证码已发送，请查看邮箱'))
      if (captchaVisible) {
        setCaptchaToken('')
        setCaptchaResetKey((value) => value + 1)
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? cleanDisplayText(err.message, '验证码发送失败，请稍后重试')
          : '验证码发送失败，请稍后重试',
      )
      if (captchaVisible) {
        setCaptchaToken('')
        setCaptchaResetKey((value) => value + 1)
      }
    } finally {
      setSendingCode(false)
    }
  })

  useEffect(() => {
    if (mode === 'login') return
    void refreshRemoteConfig().catch((err) => {
      setError(
        err instanceof Error
          ? cleanDisplayText(err.message, '暂时无法加载账号设置，请稍后重试')
          : '暂时无法加载账号设置，请稍后重试',
      )
    })
  }, [mode, refreshRemoteConfig])

  const submit = useLockFn(async () => {
    setError('')
    setSuccess('')
    setSubmitting(true)
    try {
      const emailProblem = validateEmailAddress(
        normalizedEmail,
        authSettings,
        enforceRegisterEmailRules,
      )
      if (emailProblem) throw new Error(emailProblem)
      if (passwordValidationMessage) throw new Error(passwordValidationMessage)
      if (emailCodeValidationMessage)
        throw new Error(emailCodeValidationMessage)

      if (mode === 'login') {
        await login(normalizedEmail, password)
        if (rememberPassword) {
          await saveRememberedLogin(normalizedEmail, password).catch(() => {
            showNotice.error('登录成功，但系统未能保存密码。')
          })
        }
        return
      }

      if (mode === 'register') {
        if (!authSettings.registerEnabled) {
          throw new Error('暂未开放注册')
        }
        if (captchaRequiredForSubmit && !getCaptchaSiteKey(authSettings)) {
          throw new Error('暂时无法完成安全验证，请联系客服')
        }
        if (captchaRequiredForSubmit && !captchaToken) {
          throw new Error('请先完成人机验证')
        }
        if (authSettings.inviteRequired && !inviteCode) {
          throw new Error('请填写邀请码')
        }
        if (authSettings.emailVerifyRequired && !normalizedEmailCode) {
          throw new Error('请填写邮箱验证码')
        }

        await register({
          email: normalizedEmail,
          password,
          invite_code: inviteCode || undefined,
          email_code: normalizedEmailCode || undefined,
          ...captchaPayload(authSettings, captchaToken),
        })
        return
      }

      if (!authSettings.forgotEnabled) {
        throw new Error('暂时无法重置密码')
      }
      if (!normalizedEmailCode) {
        throw new Error('请填写邮箱验证码')
      }

      const response = await client.forgetPassword({
        email: normalizedEmail,
        password,
        email_code: normalizedEmailCode,
      })
      setMode('login')
      setPassword('')
      setShowPassword(false)
      setEmailCode('')
      setVerificationSent(false)
      setCaptchaToken('')
      setCaptchaResetKey((value) => value + 1)
      setSuccess(responseMessage(response, '密码已重置，请使用新密码登录'))
    } catch (err) {
      setError(
        err instanceof Error
          ? cleanDisplayText(err.message, '操作失败，请稍后重试')
          : '操作失败，请稍后重试',
      )
      if (captchaVisible) {
        setCaptchaToken('')
        setCaptchaResetKey((value) => value + 1)
      }
    } finally {
      setSubmitting(false)
    }
  })

  const brandName = cleanDisplayText(remote.remoteConfig.APP_NAME, 'MuaCloud')
  const welcome = cleanDisplayText(remote.remoteConfig.login_title, '')
  const passwordLabel = mode === 'forgot' ? '新密码' : '密码'
  const submitLabel =
    mode === 'login' ? '登录' : mode === 'register' ? '注册并登录' : '重置密码'
  const changeMode = (value: LoginMode) => {
    loginEditedRef.current = true
    setPassword('')
    setShowPassword(false)
    setMode(value)
    setError('')
    setSuccess('')
    setEmailCode('')
    setVerificationSent(false)
    setCaptchaToken('')
    setCaptchaResetKey((current) => current + 1)
  }

  return (
    <Box
      data-tauri-drag-region="true"
      sx={({ palette }) => {
        const dark = palette.mode === 'dark'
        return {
          '--auth-accent': dark ? '#63DCB8' : '#087F63',
          '--auth-muted': dark ? '#ADC1D9' : '#506780',
          '--auth-border': dark ? '#37516F' : '#D5E1EF',
          '--auth-card': dark ? '#17273B' : '#fff',
          '--auth-track': dark ? '#0F2035' : '#EDF4FA',
          position: 'relative',
          height: '100%',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          boxSizing: 'border-box',
          px: 2,
          pt:
            mode === 'register'
              ? 'clamp(10px, 2.5vh, 18px)'
              : 'clamp(12px, 4.8vh, 30px)',
          pb: 'clamp(8px, 2.6vh, 18px)',
          '@media (max-height: 540px)': { pt: 1.25, pb: 1, px: 1.5 },
          '@media (max-width: 390px)': { px: 1 },
          '& .MuiFormControl-root': { minWidth: 0 },
          color: dark ? '#F2FAF7' : '#122945',
          background: dark
            ? 'radial-gradient(ellipse at 16% 0%, #183E69, transparent 60%), #0D1A2B'
            : 'radial-gradient(ellipse at 16% 0%, #C8E4FF, transparent 62%), linear-gradient(145deg, #F5FAFF, #E3F6F4)',
          '& .MuiButton-root': {
            textTransform: 'none',
            fontWeight: 600,
            borderRadius: '10px',
          },
          '& .MuiButton-text:not(.Mui-disabled)': {
            color: 'var(--auth-accent)',
          },
          '& .MuiOutlinedInput-root': {
            height: 44,
            borderRadius: '10px',
            fontSize: 14,
            color: 'inherit',
            '&:not(.Mui-error) fieldset': { borderColor: 'var(--auth-border)' },
            '&:not(.Mui-error):hover fieldset': {
              borderColor: 'var(--auth-muted)',
            },
            '&.Mui-focused:not(.Mui-error)': {
              boxShadow: '0 0 0 3px rgba(17, 168, 123, 0.13)',
              '& fieldset': {
                borderColor: 'var(--auth-accent)',
                borderWidth: 1,
              },
            },
          },
          '& .MuiInputBase-input::placeholder': {
            opacity: 0.85,
            color: 'var(--auth-muted)',
          },
          '& .MuiFormHelperText-root': { mx: 0 },
          '& .MuiAlert-message': { overflowWrap: 'anywhere' },
          '& .MuiCheckbox-root.Mui-checked': { color: 'var(--auth-accent)' },
          '& label:not(.MuiFormControlLabel-root)': {
            fontSize: 13,
            lineHeight: '20px',
            fontWeight: 600,
          },
        }
      }}
    >
      <Tooltip title="关闭">
        <IconButton
          size="small"
          aria-label="关闭"
          data-tauri-drag-region="false"
          onClick={() => {
            if (isTauriRuntime()) void getCurrentWindow().close()
          }}
          sx={{
            position: 'absolute',
            top: 9,
            right: 10,
            zIndex: 1,
            width: 30,
            height: 30,
            borderRadius: '8px',
            color: 'var(--auth-muted)',
            '&:hover': { bgcolor: '#FDE8E8', color: '#C52E36' },
          }}
        >
          <CloseRounded fontSize="small" />
        </IconButton>
      </Tooltip>
      <Box
        sx={{
          width: 'min(408px, 100%)',
          my: 'auto',
          minHeight: 0,
          maxHeight: '100%',
          display: 'flex',
          flexDirection: 'column',
          '& > *': { flexShrink: 0 },
          '& > form': { flexShrink: 1 },
        }}
      >
        <Stack
          direction="row"
          spacing={1.35}
          data-tauri-drag-region="true"
          sx={{
            alignItems: 'center',
            justifyContent: 'center',
            mb: 'clamp(10px, 3vh, 22px)',
            px: 4,
            '@media (max-height: 585px)': {
              mb: 1.25,
              '& img': { width: 32, height: 32 },
              '& h1': { fontSize: 21 },
            },
          }}
        >
          <Box
            component="img"
            src={brandLogo}
            alt=""
            draggable={false}
            sx={{
              width: 40,
              height: 40,
              borderRadius: '11px',
              boxShadow: '0 6px 14px #087F6324',
              pointerEvents: 'none',
            }}
          />
          <Typography
            component="h1"
            noWrap
            data-tauri-drag-region="true"
            sx={{
              fontSize: 24,
              fontWeight: 750,
              lineHeight: 1.3,
              letterSpacing: '-0.6px',
            }}
          >
            {brandName}
          </Typography>
        </Stack>
        <Stack
          component="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (canSubmit) void submit()
          }}
          sx={{
            minHeight: 0,
            gap: mode === 'register' ? 1.1 : 1.75,
            p: mode === 'register' ? '16px 22px' : '22px 26px 24px',
            '& > *': { flexShrink: 0 },
            '& > [data-auth-fields]': { flexShrink: 1 },
            '@media (max-height: 560px), (max-width: 420px)': {
              p: '16px 20px',
              gap: 1.25,
            },
            '@media (max-height: 540px), (max-width: 370px)': {
              p: '12px',
              gap: 1,
            },
            border: '1px solid var(--auth-border)',
            borderRadius: '20px',
            bgcolor: 'var(--auth-card)',
            boxShadow:
              '0 14px 42px rgba(19, 56, 93, 0.07), 0 2px 6px rgba(19, 56, 93, 0.035)',
          }}
        >
          {mode === 'forgot' ? (
            <Box>
              <Stack
                direction="row"
                sx={{ alignItems: 'center', justifyContent: 'space-between' }}
              >
                <Typography
                  component="h2"
                  sx={{ fontSize: 20, fontWeight: 700 }}
                >
                  找回密码
                </Typography>
                <Button size="small" onClick={() => changeMode('login')}>
                  返回登录
                </Button>
              </Stack>
              <Typography
                sx={{
                  color: 'var(--auth-muted)',
                  mt: 0.75,
                  fontSize: 13,
                  '@media (max-height: 540px)': { display: 'none' },
                }}
              >
                请输入注册邮箱，使用邮件中的验证码重置密码。
              </Typography>
            </Box>
          ) : authSettings.registerEnabled ? (
            <Tabs
              aria-label="账户操作"
              value={mode}
              onChange={(_, value: LoginMode) => changeMode(value)}
              variant="fullWidth"
              sx={{
                minHeight: 42,
                p: '4px',
                boxSizing: 'border-box',
                borderRadius: '11px',
                bgcolor: 'var(--auth-track)',
                '& .MuiTabs-indicator': { display: 'none' },
                '& .MuiTab-root': {
                  minHeight: 34,
                  py: 0.5,
                  fontSize: 14,
                  fontWeight: 600,
                  borderRadius: '8px',
                  color: 'var(--auth-muted)',
                  '&.Mui-selected': {
                    bgcolor: 'var(--auth-card)',
                    color: 'var(--auth-accent)',
                    boxShadow: '0 1px 4px #0D493821',
                  },
                },
              }}
            >
              <Tab value="login" label="登录" />
              <Tab value="register" label="注册" />
            </Tabs>
          ) : (
            <Typography component="h2" sx={{ fontSize: 20, fontWeight: 700 }}>
              登录账号
            </Typography>
          )}
          <Stack
            ref={fieldsRef}
            data-auth-fields=""
            sx={{
              minHeight: 0,
              overflowY: 'auto',
              overscrollBehavior: 'contain',
              mx: '-10px',
              px: '10px',
              py: '4px',
              scrollPaddingBlock: '6px',
              gap: mode === 'login' ? 1.8 : 1,
              '& > *': { flexShrink: 0 },
              '@media (max-height: 585px)': {
                '& .MuiOutlinedInput-root, & .auth-code-button': { height: 40 },
              },
              '@media (max-height: 540px)': {
                gap: 1,
                '& .MuiOutlinedInput-root, & .auth-code-button': { height: 36 },
              },
              '&::-webkit-scrollbar': { width: '5px' },
              '&::-webkit-scrollbar-thumb': { background: 'var(--auth-muted)' },
            }}
          >
            {mode === 'login' && welcome && welcome !== '欢迎使用' && (
              <Typography
                sx={{
                  fontSize: 13,
                  color: 'var(--auth-muted)',
                  overflowWrap: 'anywhere',
                }}
              >
                {welcome}
              </Typography>
            )}
            {error && <Alert severity="error">{error}</Alert>}
            {success && <Alert severity="success">{success}</Alert>}
            {modeDisabled && (
              <Alert
                severity="info"
                action={
                  <Button size="small" onClick={() => changeMode('login')}>
                    返回登录
                  </Button>
                }
              >
                {mode === 'register' ? '暂未开放注册' : '暂时无法重置密码'}
              </Alert>
            )}
            <Stack spacing={0.75}>
              <label htmlFor="auth-email">邮箱地址</label>
              {usesRegisterEmailSuffixSelect ? (
                <Stack direction="row" spacing={1}>
                  <TextField
                    id="auth-email"
                    placeholder="邮箱前缀"
                    value={registerEmailLocal}
                    onChange={(event) =>
                      setRegisterEmailLocal(event.target.value)
                    }
                    autoComplete="email"
                    error={Boolean(emailValidationMessage)}
                    helperText={emailValidationMessage || undefined}
                    fullWidth
                  />
                  <TextField
                    select
                    value={registerEmailSuffixValue}
                    onChange={(event) =>
                      setRegisterEmailSuffix(event.target.value)
                    }
                    slotProps={{
                      select: {
                        SelectDisplayProps: { 'aria-label': '邮箱后缀' },
                      },
                    }}
                    sx={{
                      width: '45%',
                      flexShrink: 0,
                      minWidth: 'min(146px, 56%)',
                    }}
                  >
                    {registerEmailSuffixOptions.map((suffix) => (
                      <MenuItem value={suffix} key={suffix}>
                        @{suffix}
                      </MenuItem>
                    ))}
                  </TextField>
                </Stack>
              ) : (
                <TextField
                  id="auth-email"
                  type="email"
                  placeholder="请输入邮箱地址"
                  value={email}
                  onChange={(event) => {
                    loginEditedRef.current = true
                    setEmail(event.target.value)
                  }}
                  autoComplete="email"
                  error={Boolean(emailValidationMessage)}
                  helperText={emailValidationMessage || undefined}
                  fullWidth
                />
              )}
            </Stack>
            <Stack spacing={0.75}>
              <label htmlFor="auth-password">{passwordLabel}</label>
              <TextField
                id="auth-password"
                placeholder={mode === 'login' ? '请输入密码' : '至少 8 位'}
                value={password}
                onChange={(event) => {
                  loginEditedRef.current = true
                  setPassword(event.target.value)
                }}
                type={showPassword ? 'text' : 'password'}
                autoComplete={
                  mode === 'login' ? 'current-password' : 'new-password'
                }
                error={Boolean(passwordValidationMessage)}
                helperText={passwordValidationMessage || undefined}
                slotProps={{
                  input: {
                    endAdornment: (
                      <IconButton
                        size="small"
                        edge="end"
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}
                        aria-pressed={showPassword}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setShowPassword((show) => !show)}
                        sx={{ color: 'var(--auth-muted)' }}
                      >
                        <svg
                          aria-hidden="true"
                          width="19"
                          height="19"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M2 12S5 5 12 5s10 7 10 7-3 7-10 7S2 12 2 12Z" />
                          <circle cx="12" cy="12" r="3" />
                          {showPassword && <path d="M3 3l18 18" />}
                        </svg>
                      </IconButton>
                    ),
                  },
                }}
                fullWidth
              />
            </Stack>
            {mode === 'login' && (
              <Stack
                direction="row"
                sx={{ alignItems: 'center', justifyContent: 'space-between' }}
              >
                <FormControlLabel
                  sx={{
                    ml: '-6px',
                    mr: 0,
                    '& .MuiTypography-root': { fontSize: 13 },
                  }}
                  control={
                    <Checkbox
                      size="small"
                      sx={{ p: '6px', color: 'var(--auth-muted)' }}
                      checked={rememberPassword}
                      disabled={
                        !canRemember ||
                        loadingRemembered ||
                        submitting ||
                        refreshing
                      }
                      onChange={(event) => {
                        const checked = event.target.checked
                        setRememberPassword(checked)
                        if (!checked) {
                          void clearRememberedLogin().catch(() => {
                            setRememberPassword(true)
                            showNotice.error('无法移除系统保存的密码，请重试。')
                          })
                        }
                      }}
                    />
                  }
                  label="记住密码"
                />
                {authSettings.forgotEnabled && (
                  <Button
                    size="small"
                    onClick={() => changeMode('forgot')}
                    sx={{ mr: '-5px' }}
                  >
                    忘记密码？
                  </Button>
                )}
              </Stack>
            )}
            {mode === 'register' && (
              <Stack spacing={0.75}>
                <label htmlFor="auth-invite">
                  {authSettings.inviteRequired ? '邀请码' : '邀请码（选填）'}
                </label>
                <TextField
                  id="auth-invite"
                  placeholder={
                    authSettings.inviteRequired
                      ? '请输入邀请码'
                      : '没有邀请码可留空'
                  }
                  value={inviteCode}
                  onChange={(event) => setInviteCode(event.target.value)}
                  required={authSettings.inviteRequired}
                  fullWidth
                />
              </Stack>
            )}
            {captchaVisible && (
              <CaptchaControl
                settings={authSettings}
                resetKey={captchaResetKey}
                onTokenChange={setCaptchaToken}
                onError={setError}
              />
            )}
            {needsEmailCode && (
              <Stack spacing={0.75}>
                <label htmlFor="auth-code">邮箱验证码</label>
                <Stack direction="row" spacing={1}>
                  <TextField
                    id="auth-code"
                    placeholder="6 位数字"
                    value={emailCode}
                    onChange={(event) => setEmailCode(event.target.value)}
                    autoComplete="one-time-code"
                    error={Boolean(emailCodeValidationMessage)}
                    helperText={emailCodeValidationMessage || undefined}
                    slotProps={{
                      htmlInput: { inputMode: 'numeric', maxLength: 6 },
                    }}
                    required
                    fullWidth
                  />
                  <Button
                    variant="outlined"
                    className="auth-code-button"
                    startIcon={
                      sendingCode ? (
                        <CircularProgress color="inherit" size={16} />
                      ) : (
                        <EmailRounded />
                      )
                    }
                    disabled={
                      !normalizedEmail ||
                      Boolean(emailValidationMessage) ||
                      sendingCode ||
                      submitting ||
                      refreshing ||
                      (captchaRequiredForCode &&
                        (!captchaToken || !getCaptchaSiteKey(authSettings)))
                    }
                    onClick={() => void sendVerificationCode()}
                    sx={{
                      minWidth: 126,
                      height: 44,
                      '@media (max-width: 360px)': {
                        minWidth: 103,
                        px: 1,
                        '& .MuiButton-startIcon': { display: 'none' },
                      },
                      flexShrink: 0,
                      '&:not(.Mui-disabled)': {
                        color: 'var(--auth-accent)',
                        borderColor: 'var(--auth-accent)',
                      },
                    }}
                  >
                    {verificationSent ? '重新发送' : '发送验证码'}
                  </Button>
                </Stack>
              </Stack>
            )}
          </Stack>
          <XboardActionButton
            type="submit"
            size="large"
            fullWidth
            startIcon={
              submitting || refreshing ? (
                <CircularProgress color="inherit" size={18} />
              ) : undefined
            }
            disabled={!canSubmit}
            sx={{
              minHeight: 'clamp(40px, 8vh, 46px)',
              fontSize: 15,
              bgcolor: '#087F63',
              color: '#fff',
              boxShadow: '0 4px 12px #087F6326',
              '&:hover': { bgcolor: '#076C55' },
              '&.Mui-disabled': {
                bgcolor: 'var(--auth-track)',
                color: 'var(--auth-muted)',
              },
            }}
          >
            {submitLabel}
          </XboardActionButton>
        </Stack>
        <Box
          sx={{
            display: 'flex',
            justifyContent: 'center',
            mt: 'clamp(4px, 1.6vh, 14px)',
          }}
        >
          <Button
            variant="text"
            size="small"
            startIcon={<WifiOffRounded fontSize="small" />}
            onClick={enterOfflineMode}
            sx={{
              '&.MuiButton-root.MuiButton-text': {
                color: 'var(--auth-muted)',
                fontWeight: 500,
              },
            }}
          >
            使用本地订阅（离线模式）
          </Button>
        </Box>
      </Box>
    </Box>
  )
}

const OfflineConnectPanel = () => {
  const navigate = useNavigate()
  const { exitOfflineMode } = useXboard()

  return (
    <XboardPage
      title="离线模式"
      subtitle="不登录账号，直接使用本地订阅联网"
      action={
        <Button
          variant="outlined"
          startIcon={<LoginRounded />}
          onClick={exitOfflineMode}
        >
          返回登录
        </Button>
      }
    >
      <Stack spacing={2}>
        <Alert severity="info">
          离线模式使用本地订阅。请先在「管理订阅」中导入并启用订阅，再到「选择节点」切换线路。登录后会自动恢复账户订阅。
        </Alert>

        <Grid container spacing={1.5}>
          <Grid size={{ xs: 12, md: 6 }}>
            <EnhancedCard
              title="网络设置"
              icon={<DnsOutlined />}
              iconColor="primary"
            >
              <ProxyTunCard />
            </EnhancedCard>
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <EnhancedCard
              title="代理模式"
              icon={<RouterOutlined />}
              iconColor="info"
            >
              <ClashModeCard showCurrentNodeSelector />
            </EnhancedCard>
          </Grid>
        </Grid>

        <Stack direction="row" spacing={1.5}>
          <XboardActionButton
            startIcon={<CloudSyncRounded />}
            onClick={() => navigate('/profiles')}
          >
            管理订阅
          </XboardActionButton>
          <Button variant="outlined" onClick={() => navigate('/proxies')}>
            选择节点
          </Button>
        </Stack>
      </Stack>
    </XboardPage>
  )
}

const ConnectPage = () => {
  const { session, booting, offlineMode } = useXboard()

  if (booting) {
    return (
      <Box
        sx={{
          height: '100%',
          display: 'grid',
          placeItems: 'center',
          bgcolor: 'background.paper',
        }}
        data-tauri-drag-region="true"
      >
        <Stack sx={{ alignItems: 'center' }} spacing={2}>
          <Box
            component="img"
            src={brandLogo}
            alt=""
            sx={{ width: 60, height: 60, borderRadius: 1, objectFit: 'cover' }}
          />
          <CircularProgress size={26} />
          <Typography color="text.secondary">正在准备登录环境</Typography>
        </Stack>
      </Box>
    )
  }

  if (!session) return offlineMode ? <OfflineConnectPanel /> : <AuthPanel />

  return <HomeDashboard />
}

export default ConnectPage
