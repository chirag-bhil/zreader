/* A short, honest log of the AI calls this server actually made.
 *
 * The reader's complaint was "we don't know if AI will really answer": seeing
 * the last calls — what kind, which model, how long, and how it failed — is the
 * most direct answer there is.
 *
 * In memory on purpose: no schema change, no bookkeeping the user has to clean
 * up, and it resets on restart (which the settings UI says out loud). */

export interface AiCallRecord {
  at: number
  /** which feature made the call: chat, lookup, characters, mood, … */
  kind: string
  provider: string
  model: string
  latencyMs: number
  ok: boolean
  errorKind?: string
  message?: string
  detail?: string | null
  retryAfterSeconds?: number | null
}

const LIMIT = 50
const records: AiCallRecord[] = []

export function recordAiCall(record: AiCallRecord): void {
  records.push(record)
  if (records.length > LIMIT) records.splice(0, records.length - LIMIT)
}

export function listAiCalls(): AiCallRecord[] {
  return [...records]
}

export function clearAiCalls(): void {
  records.length = 0
}

/** how often each kind of call actually succeeded — the honest version of a
 *  "is AI working?" number, and the one a reader can act on */
export function aiCallSummary(): { total: number; failed: number; lastAt: number | null } {
  return {
    total: records.length,
    failed: records.filter(r => !r.ok).length,
    lastAt: records.length ? records[records.length - 1].at : null,
  }
}

/** the typical time one call of this kind takes — measured, not guessed.
 *  It is what turns "this will cost you 40 requests" into "…and about
 *  six minutes", which is the number a reader on a free tier needs. */
export function averageLatencyMs(kind: string): number | null {
  const samples = records.filter(r => r.kind === kind && r.ok && r.latencyMs > 0)
  if (!samples.length) return null
  const total = samples.reduce((sum, r) => sum + r.latencyMs, 0)
  return Math.round(total / samples.length)
}
