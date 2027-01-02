/** Google 官方的 Gemini 接口。中转站和自建网关不算：它们的自定义请求头可能就是拿来鉴权的 */
function isGoogleEndpoint(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === 'generativelanguage.googleapis.com'
  } catch {
    return false
  }
}

const KEY_HEADERS = new Set(['x-goog-api-key', 'authorization'])

/**
 * 发给 Google 官方接口时，去掉自定义请求头里的密钥，让 API Key 栏填的那把生效。
 *
 * Google SDK 见到现成的 `x-goog-api-key` 就不再放自己的密钥，我们自己拼的请求也是
 * 自定义头最后合并。用户换了新密钥、请求头里还留着旧的，发出去的就一直是旧的那把
 * （GitHub Issue #28）。
 *
 * API Key 栏没填时不要调用：那时请求头里的密钥是唯一的一把。
 */
export function withoutStaleGoogleKey(
  baseUrl: string,
  headers: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!headers || !isGoogleEndpoint(baseUrl)) return headers
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !KEY_HEADERS.has(name.toLowerCase()))
  )
}
