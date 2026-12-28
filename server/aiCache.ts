import { createHash } from 'node:crypto'
import { getDb } from './db.ts'

/* The answer cache.
 *
 *  A lookup of the same word in the same paragraph, or a summary of the same
 *  part of the book, is the SAME question — and on a metered provider it is
 *  paid for again every time. The cache makes it free.
 *
 *  The key is the whole contract:
 *   - the model and the provider (a different model may answer differently)
 *   - the prompt template (a different prompt is a different answer)
 *   - the language
 *   - the question itself
 *   - the SPOILER GATE (how far into the book the answer was allowed to
 *     look) — without this, a full-book answer could be served to a
 *     spoiler-free reader, which would be a permanent, silent leak
 *   - the index's content hash (the book changed → the answer is stale)
 *
 *  Failures are never cached: a quota error must not become the answer.
 */

const TTL_MS = 14 * 24 * 60 * 60 * 1000
const MAX_ROWS = 2_000

/** a stable key from the parts that define an answer */
export const answerCacheKey = (parts: (string | number | null | undefined)[]): string =>
  createHash('sha256').update(parts.map(part => String(part ?? '')).join(' ')).digest('hex').slice(0, 32)

/** the index's content hash — the "the book changed" signal */
export const indexContentHash = (bookId: string): string =>
  getDb().getIndexMeta(bookId)?.content_hash ?? ''

export function cachedAnswer<T>(bookId: string, kind: string, key: string): T | null {
  if (!bookId) return null
  const row = getDb().getAiCache(bookId, kind, key)
  if (!row) return null
  if (Date.now() - row.created_at > TTL_MS) {
    // this entry is stale — drop it alone. Wiping the book's whole cache
    // because one answer expired threw away every still-good answer with it.
    getDb().deleteAiCacheEntry(bookId, kind, key)
    return null
  }
  try {
    return JSON.parse(row.payload) as T
  } catch {
    return null
  }
}

export function cacheAnswer(bookId: string, kind: string, key: string, payload: unknown): void {
  if (!bookId) return
  try {
    getDb().setAiCache(bookId, kind, key, JSON.stringify(payload))
    getDb().purgeAiCache(TTL_MS, MAX_ROWS)
  } catch {
    // a cache that cannot be written must never break the feature
  }
}
