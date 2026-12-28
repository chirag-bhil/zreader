import type { DialogueSegment } from '../api'

/* Theatre mode text matching: the AI returns verbatim quotes from the
 * indexed chapter text; TTS sentences come from the DOM. Char offsets are
 * unreliable across the two (chunk seams, whitespace), so a sentence is
 * matched to its speaker by normalized whole-phrase containment in either
 * direction. A missed match degrades to the narrator voice — never to
 * broken audio. */

const WORD_ONLY = /[^\p{L}\p{N}]+/gu

export const normalizeForMatch = (value: string): string =>
  value.toLowerCase().replace(WORD_ONLY, ' ').replace(/\s+/g, ' ').trim()

/** "padded" containment so a short quote like "yes" can't match inside
 *  "yesterday" — phrases must align on word boundaries */
const containsPhrase = (haystack: string, needle: string): boolean =>
  needle.length > 0 && ` ${haystack} `.includes(` ${needle} `)

export function speakerForText<T extends DialogueSegment>(
  text: string,
  segments: T[],
): T | null {
  const norm = normalizeForMatch(text)
  if (!norm) return null
  let best: T | null = null
  let bestLen = 0
  for (const seg of segments) {
    const q = normalizeForMatch(seg.quote)
    if (!q) continue
    // sentence wraps the quote (quote + attribution tag): always reliable
    let match = containsPhrase(norm, q)
    // sentence inside a larger quote (a quote spanning several TTS
    // sentences): only accept when the sentence covers a real part of the
    // quote — a bare name like a chapter heading must not match just
    // because the quote happens to contain that word
    if (!match && containsPhrase(q, norm) && norm.length / q.length >= 0.4) match = true
    if (!match) continue
    // the longest matching quote wins — multi-sentence quotes are more
    // specific than a bare "Yes." that may occur dozens of times
    if (q.length > bestLen) {
      best = seg
      bestLen = q.length
    }
  }
  return best
}
