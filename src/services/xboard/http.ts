import { fetch as tauriFetch } from '@tauri-apps/plugin-http'

import { isTauriRuntime } from '@/utils/tauri'

type XboardFetchOptions = RequestInit & {
  connectTimeout?: number
  maxBytes?: number
}

// The caller only consumes UTF-8 text. Keep the deadline active through the
// last chunk, even when a transport ignores AbortSignal during body reads.
const readBody = async (
  response: Response,
  limit: number,
  signal: AbortSignal,
) => {
  const reader = response.body?.getReader?.()
  if (!reader) {
    const text = await response.text()
    signal.throwIfAborted()
    if (new TextEncoder().encode(text).byteLength > limit) {
      throw new Error('服务端响应过大')
    }
    return text
  }
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) {
        cancel()
        throw new Error('服务端响应过大')
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    signal.throwIfAborted()
    return text + decoder.decode()
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export const xboardFetch = async (
  url: string,
  options: XboardFetchOptions = {},
) => {
  const {
    connectTimeout,
    maxBytes = 1024 * 1024,
    signal: external,
    ...fetchOptions
  } = options
  const controller = new AbortController()
  const { signal } = controller
  const abort = () => controller.abort()
  if (external?.aborted) throw new Error('请求已取消')
  external?.addEventListener('abort', abort, { once: true })
  const timeout = connectTimeout
    ? window.setTimeout(abort, connectTimeout)
    : undefined
  const failure = new Promise<never>((_, reject) => {
    signal.addEventListener(
      'abort',
      () =>
        reject(
          new Error(external?.aborted ? '请求已取消' : '请求超时，请稍后重试'),
        ),
      { once: true },
    )
  })
  try {
    const request = async () => {
      const response = isTauriRuntime()
        ? await tauriFetch(url, {
            ...fetchOptions,
            connectTimeout,
            signal,
            maxRedirections: 0,
          })
        : await fetch(url, { ...fetchOptions, signal, redirect: 'error' })
      if (signal.aborted) {
        void response.body?.cancel().catch(() => {})
        throw new Error('请求已取消')
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {})
        throw new Error('服务地址返回重定向')
      }
      const text = await readBody(response, maxBytes, signal)
      return new Response(text || null, {
        status: response.status,
        headers: response.headers,
      })
    }
    return await Promise.race([request(), failure])
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout)
    external?.removeEventListener('abort', abort)
  }
}
