/* One honest status model for every AI call.
 *
 * The kinds describe what a READER can do about a failure — fix config, wait,
 * switch provider, just retry — rather than which vendor said it, because this
 * app is self-hosted and may be pointed at anything from a 4k local model to a
 * free tier to a paid key. Nothing here may assume a provider.
 *
 * Lives in its own module (with the error primitives) so both `ai.ts` and the
 * feature routers can describe a failure identically without an import cycle.
 */

import { AiDeadlineError, AiProviderResponseError } from './aiRuntime.ts'

export class HttpError extends Error {
  status: number
  body: string
  retryAfter: string | null
  constructor(status: number, body: string, headers?: Headers) {
    super(`http-${status} ${body.slice(0, 200)}`)
    this.status = status
    this.body = body
    this.retryAfter = headers?.get('retry-after') ?? headers?.get('x-ratelimit-reset-after') ?? null
  }
}

/** provider is out of quota/credits — the client shows a friendly state */
export class QuotaError extends Error {
  constructor(message: string) {
    super(message)
  }
}

const QUOTA_PATTERN = /RESOURCE_EXHAUSTED|quota|insufficient balance|insufficient_quota|credit|billing|exceeded your current limit/i

/** OpenRouter-style "this slug was retired" notices (404) that name a replacement */
const MODEL_GONE_PATTERN = /model is unavailable|no longer available|use this slug instead|model not found|does not exist/i

export const providerErrorDetail = (body: string): string => {
  const fallback = body.replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!fallback) return ''
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const error = parsed.error && typeof parsed.error === 'object'
      ? parsed.error as Record<string, unknown>
      : null
    for (const value of [error?.message, error?.detail, parsed.message, parsed.detail, parsed.error]) {
      if (typeof value === 'string' && value.trim()) return value.replace(/\s+/g, ' ').trim().slice(0, 400)
    }
  } catch { /* plain-text provider error */ }
  return fallback
}

export type ProviderErrorKind = 'quota' | 'rate-limit' | 'auth' | 'config' | 'provider' | 'network'

/** Everything the UI needs to explain a failure, provider-agnostically.
 *  `retryable` is the honest answer to "will pressing retry help?". */
export type AiErrorKind = ProviderErrorKind | 'timeout' | 'invalid-response' | 'unknown'

export interface AiErrorReport {
  kind: AiErrorKind
  message: string
  /** the provider's own words, when it gave any */
  detail: string | null
  retryable: boolean
  retryAfterSeconds: number | null
  provider: string | null
  model: string | null
  httpStatus: number | null
}

export const classifyProviderError = (err: unknown): { kind: ProviderErrorKind; message: string } => {
  const message = err instanceof Error ? err.message : 'AI request failed'
  // A provider can describe a 429 as quota exhaustion (Gemini commonly does)
  // while also giving a retry window. A window makes it a temporary limit;
  // without one, preserve a hard quota classification so the job does not
  // spend eight more requests retrying a daily/account cap.
  if (err instanceof HttpError && err.status === 429) {
    const hasWindow = !!err.retryAfter || /retry (?:in|after)\s+[\d.]+\s*s/i.test(err.body)
    if (!hasWindow && QUOTA_PATTERN.test(err.body)) {
      return { kind: 'quota', message: 'The AI provider is out of quota or credits — try again later or switch providers.' }
    }
    return { kind: 'rate-limit', message: `The AI provider rate-limited this request (HTTP 429).${err.retryAfter ? ` Retry after ${err.retryAfter}s.` : ''}` }
  }
  if (err instanceof HttpError && err.status === 402) {
    // OpenRouter reserves credits against the REQUESTED max_tokens: a 402 can
    // mean the account cannot cover the requested cap, not only dead balance
    return { kind: 'quota', message: 'The AI provider needs more credits for this request (HTTP 402) — top up the key or pick a cheaper model in Settings → AI.' }
  }
  if (err instanceof QuotaError || QUOTA_PATTERN.test(err instanceof HttpError ? err.body : message)) {
    return { kind: 'quota', message: 'The AI provider is out of quota or credits — try again later or switch providers.' }
  }
  if (err instanceof AiProviderResponseError) {
    return { kind: 'provider', message: err.message }
  }
  if ((err instanceof HttpError && [401, 403].includes(err.status)) || message.startsWith('http-401') || message.startsWith('http-403')) {
    return { kind: 'auth', message: 'The AI provider rejected the API key. Check your key and provider settings.' }
  }
  if (err instanceof HttpError && err.status === 404 && MODEL_GONE_PATTERN.test(err.body)) {
    // a retired/renamed model slug (e.g. an ":free" variant upstream removed)
    // — name the replacement so the fix is one edit in Settings → AI
    const suggestion = err.body.match(/use this slug instead:\s*([^\s"',}]+)/i)?.[1]
    return {
      kind: 'config',
      message: `The configured AI model is no longer available on this provider${suggestion ? ` — use "${suggestion}" instead` : ''}. Update it in Settings → AI.`,
    }
  }
  if (message === 'no-api-key' || message === 'no-config') {
    return { kind: 'config', message: 'No AI provider configured.' }
  }
  if (err instanceof HttpError) {
    const detail = providerErrorDetail(err.body)
    return { kind: 'provider', message: `Provider returned HTTP ${err.status}${detail ? `: ${detail}` : ''}` }
  }
  return { kind: 'provider', message: 'The AI provider returned an error.' }
}

/** Gemini's 429 body says exactly how long to wait ("Please retry in 18.3s")
 *  — free tiers reset per minute, so honoring that window (bounded) turns
 *  hard failures into a short pause instead of a quota-exhausted error */
export const retryAfterSeconds = (err: unknown): number | null => {
  if (err instanceof HttpError && err.retryAfter) {
    const headerSeconds = Number(err.retryAfter)
    if (Number.isFinite(headerSeconds) && headerSeconds >= 0) return Math.min(Math.ceil(headerSeconds) + 1, 24 * 60 * 60)
  }
  const message = err instanceof Error ? err.message : ''
  const m = message.match(/retry in ([\d.]+)\s*s/i) ?? message.match(/retry after ([\d.]+)\s*s/i)
  if (!m) return null
  const sec = Number(m[1])
  return Number.isFinite(sec) && sec >= 0 ? Math.min(Math.ceil(sec) + 1, 24 * 60 * 60) : null
}

const TIMEOUT_PATTERN = /timed out|timeout|aborted without|deadline/i

/** Will a retry plausibly help? Only these kinds are transient: a wrong key,
 *  a retired model or a missing config will fail identically forever.
 *
 *  Quota (including a 402) is NOT retryable — the account cannot cover the
 *  request, so pressing retry just fails again. A quota error that names a
 *  window (free tiers do) is really a rate limit and is retryable. */
function isRetryable(kind: AiErrorKind, err: unknown): boolean {
  if (kind === 'auth' || kind === 'config') return false
  // a quota error that names a window is really a rate limit (free tiers do
  // this) — waiting fixes it, and the UI can count the window down
  if (kind === 'quota' || kind === 'unknown') return retryAfterSeconds(err) != null
  return true
}

/** OpenRouter's 402 body names the exact budget the balance still covers
 *  ("You requested up to 131072 tokens, but can only afford 13213") — reuse
 *  it as the retry cap so a shrinking balance shortens the answer instead of
 *  erroring. Below ~512 tokens no useful answer fits, so report instead. */
export const affordableOutputTokens = (err: unknown): number | null => {
  if (!(err instanceof HttpError) || err.status !== 402) return null
  const match = err.body.match(/can only afford (\d+)/i)
  if (!match) return null
  const tokens = Number(match[1])
  return Number.isFinite(tokens) && tokens >= 512 ? Math.floor(tokens * 0.9) : null
}

/** throw a QuotaError when the provider message indicates exhausted quota.
 *  A 429 that names a concrete retry window (free-tier Gemini) is a
 *  recoverable rate limit, not dead quota — leave it for the retry loop
 *  to wait out. */
export const assertNotQuota = (err: unknown): void => {
  const message = err instanceof Error ? err.message : ''
  // a 402 stays an HttpError: it means "this max_tokens reservation exceeds
  // the balance", which classifyProviderError explains far better than the
  // generic quota wording (and it must never be retried)
  if (err instanceof HttpError && err.status === 402) return
  if (!QUOTA_PATTERN.test(message)) return
  if (retryAfterSeconds(err) != null) return
  throw new QuotaError('provider quota exhausted')
}

export interface AiConfigLike {
  provider?: string
  model?: string
}

/** Describe any AI failure once, so every route returns the same shape and
 *  every surface can render the same truth. */
export function describeAiError(err: unknown, cfg?: AiConfigLike | null): AiErrorReport {
  const message = err instanceof Error ? err.message : String(err ?? 'AI request failed')
  // `AbortSignal.timeout()` rejects with a TimeoutError whose MESSAGE is just
  // "The operation was aborted." — matching on text alone missed it and the
  // reader was told "the provider returned an error" instead of a timeout
  const timedOut = err instanceof AiDeadlineError
    || (err instanceof Error && err.name === 'TimeoutError')
    || TIMEOUT_PATTERN.test(message)
  const classified = timedOut
    ? { kind: 'timeout' as AiErrorKind, message: 'The AI provider did not answer in time — the request was stopped. Try again, a smaller model, or a larger timeout.' }
    : (() => {
        const base = classifyProviderError(err)
        return { kind: base.kind as AiErrorKind, message: base.message }
      })()
  return {
    kind: classified.kind,
    message: classified.message,
    detail: err instanceof HttpError ? providerErrorDetail(err.body) || null : null,
    retryable: isRetryable(classified.kind, err),
    retryAfterSeconds: retryAfterSeconds(err),
    provider: cfg?.provider ?? null,
    model: cfg?.model ?? null,
    httpStatus: err instanceof HttpError ? err.status : null,
  }
}

/** The fields every AI route adds to its JSON failure body. `error` keeps the
 *  existing machine codes (quota-exhausted, no-key, …) so older clients are
 *  unaffected; the rest is the structured truth new clients render. */
export interface AiErrorPayload {
  kind: AiErrorKind
  detail: string | null
  retryable: boolean
  retryAfterSeconds: number | null
  provider: string | null
  model: string | null
  httpStatus: number | null
}

export function aiErrorPayload(err: unknown, cfg?: AiConfigLike | null): AiErrorPayload {
  const report = describeAiError(err, cfg)
  return {
    kind: report.kind,
    detail: report.detail,
    retryable: report.retryable,
    retryAfterSeconds: report.retryAfterSeconds,
    provider: report.provider,
    model: report.model,
    httpStatus: report.httpStatus,
  }
}
