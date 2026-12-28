export interface BaseUrlOption {
  label: string
  url: string
  preset?: string
}

const parse = (value: string): { host: string; path: string } | null => {
  const trimmed = value.trim()
  if (!trimmed) return null
  // readers type `api.deepseek.com` as often as a full URL
  const candidates = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? [trimmed] : [`https://${trimmed}`, `http://${trimmed}`]
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      return {
        host: url.host.toLowerCase(),
        path: url.pathname.replace(/\/+$/, '').toLowerCase(),
      }
    } catch {
      // try the next candidate
    }
  }
  return null
}

/**
 * Which known provider does a typed base URL belong to? Readers paste
 * `api.deepseek.com`, `https://api.deepseek.com/v1` or a full endpoint; all of
 * them should light up the DeepSeek preset instead of leaving them on
 * "Custom" (with an OpenAI wire format that may not even match).
 */
export function matchBaseUrlOption(
  value: string,
  options: BaseUrlOption[],
): BaseUrlOption | null {
  const typed = parse(value)
  if (!typed) return null
  const onHost = options.filter(option => {
    const candidate = parse(option.url)
    return candidate?.host === typed.host
  })
  if (!onHost.length) return null
  const exact = onHost.find(option => {
    const candidate = parse(option.url)
    if (!candidate) return false
    return typed.path === candidate.path
      || (candidate.path !== '' && typed.path.startsWith(`${candidate.path}/`))
  })
  return exact ?? onHost[0]
}
