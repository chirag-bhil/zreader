/**
 * Base-URL smarts: turn whatever URL a reader pastes into the API root the
 * wire builders append to, and work out which wire format the endpoint
 * speaks.
 *
 * Readers paste all of these for the same provider:
 *   https://api.deepseek.com
 *   https://api.deepseek.com/
 *   https://api.deepseek.com/v1
 *   https://api.deepseek.com/v1/chat/completions
 * and pick "Custom (OpenAI-compatible)" (or the wrong preset) for an
 * Anthropic- or Gemini-shaped endpoint. Everything downstream used to append
 * blindly, so half of those 404'd. Normalisation is applied at REQUEST time
 * as well as on save, so an already-stored config starts working after an
 * upgrade without the reader touching their settings.
 */

export type ProviderWire = 'openai' | 'anthropic' | 'gemini'

interface HostRule {
  wire: ProviderWire
  /** appended when the pasted URL has no path of its own */
  defaultPath: string
}

// Endpoint paths the wire builders append themselves — a pasted full
// endpoint must be reduced back to the root or the path doubles up
// (`/v1/chat/completions/chat/completions`).
const ENDPOINT_SUFFIXES = ['/chat/completions', '/completions', '/responses', '/messages', '/models']

const HOST_RULES: Record<string, HostRule> = {
  'api.openai.com': { wire: 'openai', defaultPath: '/v1' },
  'api.anthropic.com': { wire: 'anthropic', defaultPath: '/v1' },
  'generativelanguage.googleapis.com': { wire: 'gemini', defaultPath: '/v1beta' },
  'opencode.ai': { wire: 'openai', defaultPath: '/zen/go/v1' },
  'openrouter.ai': { wire: 'openai', defaultPath: '/api/v1' },
  'integrate.api.nvidia.com': { wire: 'openai', defaultPath: '/v1' },
  'api.groq.com': { wire: 'openai', defaultPath: '/openai/v1' },
  'api.mistral.ai': { wire: 'openai', defaultPath: '/v1' },
  'api.together.xyz': { wire: 'openai', defaultPath: '/v1' },
  'api.deepseek.com': { wire: 'openai', defaultPath: '/v1' },
  'api.x.ai': { wire: 'openai', defaultPath: '/v1' },
  'api.cerebras.ai': { wire: 'openai', defaultPath: '/v1' },
  'api.sambanova.ai': { wire: 'openai', defaultPath: '/v1' },
  'api.fireworks.ai': { wire: 'openai', defaultPath: '/inference/v1' },
  // Perplexity serves /chat/completions at the root — no version segment
  'api.perplexity.ai': { wire: 'openai', defaultPath: '' },
  'api.moonshot.cn': { wire: 'openai', defaultPath: '/v1' },
  'api.z.ai': { wire: 'openai', defaultPath: '/api/paas/v4' },
  'dashscope.aliyuncs.com': { wire: 'openai', defaultPath: '/compatible-mode/v1' },
  'dashscope-intl.aliyuncs.com': { wire: 'openai', defaultPath: '/compatible-mode/v1' },
}

// Local servers only get a version guess for their well-known port: anything
// else is left exactly as typed, because an unknown local gateway may serve
// the API at its root.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', 'host.docker.internal'])
const LOCAL_PORT_PATHS: Record<string, string> = {
  '11434': '/v1', // Ollama
  '1234': '/v1', // LM Studio
  '8000': '/v1', // vLLM / llama.cpp server
}

const parseUrl = (value: string): URL | null => {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url
  } catch {
    return null
  }
}

const stripEndpointSuffix = (path: string): string => {
  // Gemini's generate endpoint: /models/<model>:generateContent
  let p = path.replace(/\/models\/[^/]+:(stream)?[Gg]enerateContent$/, '')
  p = p.replace(/:(stream)?[Gg]enerateContent$/, '')
  for (const suffix of ENDPOINT_SUFFIXES) {
    if (p.toLowerCase().endsWith(suffix)) {
      p = p.slice(0, -suffix.length)
      break
    }
  }
  return p.replace(/\/+$/, '')
}

const ruleFor = (host: string, port: string): HostRule | undefined => {
  const known = HOST_RULES[host]
  if (known) return known
  if (LOCAL_HOSTS.has(host)) {
    const path = LOCAL_PORT_PATHS[port]
    return path === undefined ? undefined : { wire: 'openai', defaultPath: path }
  }
  return undefined
}

/** the API root for a pasted URL, safe to append `/chat/completions` to */
export function normalizeBaseUrl(raw: string): string {
  const value = (raw ?? '').trim()
  if (!value) return ''
  const url = parseUrl(value)
  if (!url) return value.replace(/\/+$/, '')
  const host = url.hostname.toLowerCase()
  const path = stripEndpointSuffix(url.pathname.replace(/\/+$/, ''))
  const rule = ruleFor(host, url.port)
  const finalPath = path || rule?.defaultPath || ''
  // keep any query/hash exactly as the reader wrote it — we do not
  // understand it, so we must not silently drop it
  return `${url.origin}${finalPath}${url.search}`
}

/** which wire format the endpoint speaks; unknown hosts keep the preset's */
export function inferProviderType(raw: string, fallback: ProviderWire = 'openai'): ProviderWire {
  const url = parseUrl(raw)
  if (!url) return fallback
  const rule = ruleFor(url.hostname.toLowerCase(), url.port)
  if (rule) return rule.wire
  const path = url.pathname.toLowerCase()
  if (/\/anthropic(\/|$)/.test(path) || /\/messages$/.test(path)) return 'anthropic'
  if (/\/v1beta(\/|$)/.test(path)) return 'gemini'
  return fallback
}

export interface ResolvedEndpoint {
  baseUrl: string
  type: ProviderWire
}

/** normalise + classify in one step, for the request builders */
export function resolveEndpoint(raw: string, fallback: ProviderWire = 'openai'): ResolvedEndpoint {
  const baseUrl = normalizeBaseUrl(raw)
  // An explicitly chosen Anthropic/Gemini preset is a deliberate wire choice
  // — the OpenCode gateway falls back to the Anthropic format by switching
  // the preset, so the URL must not override it. Every other case (notably
  // "Custom") takes its wire format from the base URL.
  if (fallback === 'anthropic' || fallback === 'gemini') return { baseUrl, type: fallback }
  return { baseUrl, type: inferProviderType(raw, fallback) }
}

const PRIVATE_HOST = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/

/** Is this endpoint something running on the reader's own machine or LAN?
 *  Used to keep conservative context/output limits for genuinely local models
 *  without applying them to a hosted provider the reader configured as
 *  "custom" (pasting an OpenRouter or DeepSeek URL is the common path). */
export function isLocalEndpoint(raw: string): boolean {
  const value = (raw ?? '').trim()
  if (!value) return true
  let host = ''
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`).hostname.toLowerCase()
  } catch {
    host = value.split('/')[0].split(':')[0].toLowerCase()
  }
  return LOCAL_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.localhost')
    || PRIVATE_HOST.test(host) || host === ''
}

/**
 * Readers type `api.deepseek.com` without a scheme. Accept it instead of
 * rejecting the save with "must be a valid URL": default to https, and to
 * http for local/LAN hosts where TLS is never set up.
 */
export function repairBaseUrlInput(raw: string): string {
  const value = (raw ?? '').trim()
  if (!value) return value
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value
  return `${isLocalEndpoint(value) ? 'http' : 'https'}://${value}`
}
