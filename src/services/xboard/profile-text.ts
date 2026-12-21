// Apply the import limit to the decoded body even when Content-Length is absent
// or describes only the compressed transfer.
const MAX_PROFILE_BYTES = 8 * 1024 * 1024
export async function readProfileText(response: Response) {
  if (!response.body) return response.text()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > MAX_PROFILE_BYTES) {
        void reader.cancel().catch(() => {})
        throw new Error('线路配置文件超过 8 MB，请联系在线客服')
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}
