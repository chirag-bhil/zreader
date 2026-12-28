export type AiErrorKind = 'auth' | 'config' | 'provider' | 'network' | 'quota' | 'rate-limit' | 'timeout' | 'invalid-response' | 'unknown'

/** Everything the UI needs to explain a failure honestly. `retryable` answers
 *  "will pressing retry help?", which is the question the reader actually has. */
export interface AiErrorInfo {
  kind: AiErrorKind
  /** human text to show — the server's own words when it sent any */
  message: string
  /** the provider's raw detail, when there is one worth expanding */
  detail: string | null
  retryable: boolean
  retryAfterSeconds: number | null
}

const KINDS: AiErrorKind[] = ['auth', 'config', 'provider', 'network', 'quota', 'rate-limit', 'timeout', 'invalid-response', 'unknown']

/** Classify from the message text alone. Only a fallback now: the server sends
 *  a structured report, and `parseAiError` prefers it. Kept for older servers
 *  and for errors that never reached the server (offline, abort). */
export function classifyAiError(error: unknown): AiErrorKind {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalized = message.toLowerCase()
  // the same quota vocabulary the server classifies with — a bare "429"
  // without a quota word is a rate limit, not dead quota
  if (/quota|insufficient|credit|billing|exceeded your current limit|resource_exhausted/i.test(normalized)) return 'quota'
  if (normalized.includes('no-key') || normalized.includes('no-config')) return 'config'
  if (normalized.includes('401') || normalized.includes('403') || normalized.includes('access token')) return 'auth'
  if (normalized.includes('rate-limited') || normalized.includes('rate limit')) return 'rate-limit'
  // named provider-error codes only — our own guidance text ("check your
  // connection and provider settings") used to classify as a provider failure
  if (normalized.includes('provider-error') || normalized.includes('provider returned') || normalized.includes('502')) return 'provider'
  if (normalized.includes('abort') && !normalized.includes('stopped') || normalized.includes('timeout') || normalized.includes('timed out') || normalized.includes('failed to fetch') || normalized.includes('network')) return 'network'
  return 'unknown'
}

interface ServerAiErrorBody {
  error?: unknown
  message?: unknown
  kind?: unknown
  detail?: unknown
  retryable?: unknown
  retryAfterSeconds?: unknown
}

/** The JSON body a request error carries, if any. `request()` throws
 *  `"<status> <statusText>: <body>"`, so the body is the tail from the first
 *  brace. */
function errorBody(error: unknown): ServerAiErrorBody | null {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const jsonStart = raw.indexOf('{')
  if (jsonStart === -1) return null
  try {
    const parsed = JSON.parse(raw.slice(jsonStart)) as unknown
    return parsed && typeof parsed === 'object' ? parsed as ServerAiErrorBody : null
  } catch {
    return null
  }
}

/** pull the server's human `message` out of a thrown request error like
 *  `502 Bad Gateway: {"ok":false,"message":"provider quota exhausted"}` */
export function serverErrorMessage(error: unknown, fallback: string): string {
  const body = errorBody(error)
  if (body) {
    if (typeof body.message === 'string' && body.message.trim()) return body.message
    if (typeof body.error === 'string' && body.error.trim()) return body.error
  }
  return fallback
}

/** One honest reading of any AI failure: the server's structured report when
 *  it sent one, otherwise a text-based guess. Every surface uses this so the
 *  same failure reads the same everywhere. */
export function parseAiError(error: unknown, fallback = 'The AI request failed.'): AiErrorInfo {
  const body = errorBody(error)
  const kind = typeof body?.kind === 'string' && KINDS.includes(body.kind as AiErrorKind)
    ? body.kind as AiErrorKind
    : classifyAiError(error)
  const message = serverErrorMessage(error, '')
  const retryAfter = typeof body?.retryAfterSeconds === 'number' && Number.isFinite(body.retryAfterSeconds)
    ? body.retryAfterSeconds
    : null
  const retryable = typeof body?.retryable === 'boolean'
    ? body.retryable
    : kind !== 'auth' && kind !== 'config' && !(kind === 'quota' && retryAfter == null)
  return {
    kind,
    message: message || fallback,
    detail: typeof body?.detail === 'string' && body.detail.trim() ? body.detail : null,
    retryable,
    retryAfterSeconds: retryAfter,
  }
}

/** Whether a retry is worth offering for this kind, when the server did not
 *  say (used by surfaces that show a Retry chip unconditionally today). */
export const retryHelps = (kind: AiErrorKind): boolean =>
  kind !== 'auth' && kind !== 'config'
