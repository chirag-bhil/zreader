export interface ProviderRateConfig {
  provider: string
  baseUrl: string
  model: string
}

export class AiDeadlineError extends Error {
  constructor(message = 'The AI request exceeded its total deadline.') {
    super(message)
    this.name = 'TimeoutError'
  }
}

export class AiProviderResponseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderResponseError'
  }
}

export const deadlineRemaining = (deadlineAt?: number): number =>
  deadlineAt == null ? Number.POSITIVE_INFINITY : deadlineAt - Date.now()

export const signalWithDeadline = (
  signal: AbortSignal | undefined,
  deadlineAt: number | undefined,
): AbortSignal | undefined => {
  if (deadlineAt == null) return signal
  const remaining = deadlineRemaining(deadlineAt)
  if (remaining <= 0) throw new AiDeadlineError()
  const timer = AbortSignal.timeout(remaining)
  return signal ? AbortSignal.any([signal, timer]) : timer
}

interface RateBucket {
  tail: Promise<void>
  cooldownUntil: number
  nextAllowedAt: number
  /** the minimum gap between two calls — learned from the provider's own
   *  refusals (a 429 doubles it, three successes halve it again) */
  minIntervalMs: number
  /** consecutive successes since the last refusal */
  successes: number
  /** the model this host was last called with — the cooldown is shown to the
   *  reader, and "which model" is the useful half of that */
  model: string
}

const buckets = new Map<string, RateBucket>()
const MIN_INTERVAL_MS = 500
const MAX_LEARNED_INTERVAL_MS = 5_000
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 15_000

/** Reject with the abort's OWN reason. An `AbortSignal.timeout()` aborts with a
 *  TimeoutError while a user stop aborts with an AbortError; collapsing both
 *  into a generic AbortError is why a request that ran out of deadline used to
 *  surface as "the provider returned an error" instead of a timeout. */
const abortError = (signal?: AbortSignal): Error => {
  const reason: unknown = signal?.reason
  if (reason instanceof Error) {
    return reason.name === 'TimeoutError' ? new AiDeadlineError() : reason
  }
  return new DOMException('The operation was aborted.', 'AbortError')
}

const wait = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const providerOrigin = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).origin.toLowerCase()
  } catch {
    return baseUrl.trim().toLowerCase()
  }
}

export const providerRateKey = (cfg: ProviderRateConfig): string =>
  `${providerOrigin(cfg.baseUrl)}|${cfg.provider.toLowerCase()}|${cfg.model.toLowerCase()}`

/** The bucket a provider's RATE is counted against.
 *
 *  A provider meters per host and per account, not per model: a chat on one
 *  model and a background cast walk on another would otherwise each get
 *  their own 500 ms floor and together double the rate the provider sees. */
export const hostRateKey = (cfg: ProviderRateConfig): string =>
  `${providerOrigin(cfg.baseUrl)}|${cfg.provider.toLowerCase()}`

const bucketFor = (key: string): RateBucket => {
  const existing = buckets.get(key)
  if (existing) return existing
  const bucket: RateBucket = {
    tail: Promise.resolve(),
    cooldownUntil: 0,
    nextAllowedAt: 0,
    minIntervalMs: MIN_INTERVAL_MS,
    successes: 0,
    model: '',
  }
  buckets.set(key, bucket)
  return bucket
}

export function noteProviderBackoff(
  cfg: ProviderRateConfig,
  delayMs: number,
): void {
  // the cooldown belongs to the HOST's bucket, next to the learned interval
  const bucket = bucketFor(hostRateKey(cfg))
  if (cfg.model) bucket.model = cfg.model
  bucket.cooldownUntil = Math.max(bucket.cooldownUntil, Date.now() + Math.max(0, delayMs))
}

export function noteProviderRateLimit(
  cfg: ProviderRateConfig,
  retryAfterSeconds?: number | null,
): void {
  const seconds = retryAfterSeconds != null && Number.isFinite(retryAfterSeconds)
    ? Math.max(1, Math.ceil(retryAfterSeconds))
    : DEFAULT_RATE_LIMIT_COOLDOWN_MS / 1000
  noteProviderBackoff(cfg, seconds * 1000)
  // the provider said "too fast": remember it for the rest of the session,
  // so the next call does not run into the same wall
  const bucket = bucketFor(hostRateKey(cfg))
  bucket.minIntervalMs = Math.min(MAX_LEARNED_INTERVAL_MS, Math.max(bucket.minIntervalMs * 2, MIN_INTERVAL_MS))
  bucket.successes = 0
}

export async function withProviderSlot<T>(
  cfg: ProviderRateConfig,
  task: () => Promise<T>,
  signal?: AbortSignal,
  onWait?: (delayMs: number) => void,
): Promise<T> {
  // the RATE is counted per host (a provider meters per host and account),
  // while the "this model is slow" memory stays per model
  const bucket = bucketFor(hostRateKey(cfg))
  if (cfg.model) bucket.model = cfg.model
  let release!: () => void
  const turn = new Promise<void>(resolve => { release = resolve })
  const previous = bucket.tail
  bucket.tail = previous.then(() => turn)
  try {
    await wait(0, signal)
    await previous.catch(() => undefined)
    const delay = Math.max(0, bucket.nextAllowedAt - Date.now(), bucket.cooldownUntil - Date.now())
    if (delay > 1000) onWait?.(delay)
    if (delay > 0) await wait(delay, signal)
    bucket.nextAllowedAt = Date.now() + bucket.minIntervalMs
    return await task()
  } finally {
    release()
  }
}

export function clearProviderRateLimits(): void {
  buckets.clear()
  slowProviders.clear()
}

export interface ProviderCooldown {
  /** provider rate key: origin|provider|model */
  key: string
  provider: string
  model: string
  /** milliseconds until this provider/model may be called again */
  waitMs: number
  /** the gap this app now keeps between calls to that host — it grew
   *  because the provider said "too fast" */
  intervalMs: number
}

/** Providers seen to be slow (a reasoning model on a free tier, a congested
 *  router): remembered for the session so the NEXT call gets more room instead
 *  of failing at the same wall. In-memory and per provider+model, like the
 *  cooldowns — a hint learned from behaviour, never an assumption. */
const slowProviders = new Set<string>()

export function noteProviderSlow(cfg: ProviderRateConfig): void {
  slowProviders.add(providerRateKey(cfg))
}

export function isProviderSlow(cfg: ProviderRateConfig): boolean {
  return slowProviders.has(providerRateKey(cfg))
}

/** A model that answered briskly is no longer treated as slow — and the
 *  learned interval decays back, so a provider that recovers is not slowed
 *  down for the rest of the session. */
export function noteProviderFast(cfg: ProviderRateConfig): void {
  slowProviders.delete(providerRateKey(cfg))
  const bucket = bucketFor(hostRateKey(cfg))
  if (bucket.minIntervalMs <= MIN_INTERVAL_MS) return
  bucket.successes++
  if (bucket.successes >= 3) {
    bucket.minIntervalMs = Math.max(MIN_INTERVAL_MS, Math.round(bucket.minIntervalMs / 2))
    bucket.successes = 0
  }
}

/** Live cooldowns, longest first. The settings page shows these so "the AI is
 *  just sitting there" becomes "the provider asked us to wait 20s". */
export function providerCooldowns(now = Date.now()): ProviderCooldown[] {
  const out: ProviderCooldown[] = []
  for (const [key, bucket] of buckets) {
    const waitMs = Math.max(0, bucket.cooldownUntil - now)
    // a learned interval is worth showing even when nothing is cooling down
    if (waitMs <= 0 && bucket.minIntervalMs <= MIN_INTERVAL_MS) continue
    const [, provider = ''] = key.split('|')
    out.push({ key, provider, model: bucket.model, waitMs, intervalMs: bucket.minIntervalMs })
  }
  return out.sort((a, b) => b.waitMs - a.waitMs)
}
