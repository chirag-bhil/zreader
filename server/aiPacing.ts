/* Provider-agnostic request pacing.
 *
 * Deliberately a HINT table plus a user override, never an assumption about
 * anyone's provider: an unknown host starts at zero delay and learns from the
 * scheduler's rate-limit cooldowns, while hosts known to meter aggressively
 * (and `:free` model slugs) get a small base interval so a forty-chapter walk
 * does not trip a 429 on its first few calls.
 *
 * The scheduler in aiRuntime still enforces the hard limits (per-provider
 * serialization, Retry-After cooldowns); this only spaces out requests that
 * would otherwise be sent back to back. */

export interface PacingConfig {
  mode: 'auto' | 'off'
  /** explicit milliseconds between requests; wins over the hint table */
  delayMs?: number
}

export const DEFAULT_PACING: PacingConfig = { mode: 'auto' }

/** Hosts that meter per-minute rather than per-second. A hint, not a rule —
 *  every entry has a matching user override, and an unlisted host is fine. */
const HOST_HINTS: { pattern: RegExp; ms: number; label: string }[] = [
  { pattern: /generativelanguage\.googleapis\.com/i, ms: 1200, label: 'Gemini free tier' },
  { pattern: /integrate\.api\.nvidia\.com/i, ms: 1000, label: 'NVIDIA NIM' },
  { pattern: /openrouter\.ai/i, ms: 800, label: 'OpenRouter' },
  { pattern: /api\.groq\.com/i, ms: 700, label: 'Groq' },
  { pattern: /cerebras|sambanova|fireworks|api\.together/i, ms: 600, label: 'metered endpoint' },
]

const FREE_MODEL = /:free\b|free-tier/i

export const parsePacing = (raw: unknown): PacingConfig => {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PACING }
  const value = raw as { mode?: unknown; delayMs?: unknown }
  const mode = value.mode === 'off' ? 'off' : 'auto'
  const delay = Number(value.delayMs)
  return {
    mode,
    ...(Number.isFinite(delay) && delay >= 0 ? { delayMs: Math.min(Math.round(delay), 30_000) } : {}),
  }
}

/** How long to wait before the next request, and why — the reason is shown to
 *  the reader, because "waiting 20s" and "waiting 20s because Gemini meters
 *  per minute" are very different experiences. */
export function pacingFor(
  cfg: { baseUrl: string; model?: string },
  pacing?: PacingConfig,
): { waitMs: number; reason: string | null } {
  const settings = pacing ?? DEFAULT_PACING
  if (settings.mode === 'off') return { waitMs: 0, reason: null }
  const user = Number.isFinite(settings.delayMs) ? Math.max(0, Math.round(settings.delayMs!)) : 0
  const hint = FREE_MODEL.test(cfg.model ?? '')
    ? { ms: 900, label: 'free model' }
    : HOST_HINTS.find(h => h.pattern.test(cfg.baseUrl))
  const hintMs = hint?.ms ?? 0
  const waitMs = Math.max(user, hintMs)
  if (waitMs <= 0) return { waitMs: 0, reason: null }
  return {
    waitMs,
    reason: user >= hintMs && user > 0 ? 'your pacing setting' : `${hint?.label ?? 'provider'} request limits`,
  }
}

/** Abortable sleep: a rate-limit pause must never outlive a cancelled job. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
