import { AI_INDEX_FORMAT_VERSION, getDb } from './db.ts'
import { estimateTokens } from './aiBudget.ts'

/* The source a summary is made from, chosen by the SERVER.
 *
 * The reader's spoiler setting is a promise the app makes to the reader, and
 * the client is not trusted to keep it: an old bundle (or a curious reader)
 * could post the whole book. So the server picks the text itself, from its
 * own index, and refuses anything it cannot verify.
 */

/** The source for a "story so far" recap.
 *
 *  "Everything up to here" is not a fixed-size input: at chapter 40 of a
 *  500-chapter book, one request cannot hold it — and the model that CAN
 *  hold it is not the model most readers have. So the recap takes the two
 *  ends that matter: the SETUP (the beginning the story needs) and the
 *  PLACE the reader is standing now, plus the cast it knows so far. The
 *  prompt says what it covered, so the answer never claims more. */
export function selectRecapSource(
  bookId: string,
  options: {
    currentSection: number
    sectionFraction?: number
    allowSpoilers: boolean
    maxInputTokens: number
  },
): SummarySourceSelection | null {
  const db = getDb()
  const meta = db.getIndexMeta(bookId)
  if (!meta?.chunk_count || meta.format_version !== AI_INDEX_FORMAT_VERSION) return null

  const rows = db.getChunksForSections(bookId, 0, 1_000_000)
  if (!rows.length) return null

  const bySection = new Map<number, { chapter: string; text: string; charEnd: number }>()
  for (const row of rows) {
    const entry = bySection.get(row.section_index) ?? { chapter: row.chapter, text: '', charEnd: 0 }
    entry.text += (entry.text ? '\n' : '') + row.text
    entry.charEnd = Math.max(entry.charEnd, row.char_end)
    bySection.set(row.section_index, entry)
  }
  const labels = new Map<number, string>()
  for (const [index, entry] of bySection) labels.set(index, entry.chapter)
  const totalSections = bySection.size
  const currentSection = Math.max(0, Math.min(options.currentSection, totalSections - 1))

  const read = [...bySection.keys()].filter(index => options.allowSpoilers || index <= currentSection).sort((a, b) => a - b)
  if (!read.length) return null

  // the setup gets a third of the budget, the reader's own place another
  // third, and the current chapter the rest
  const budget = options.maxInputTokens
  const setupTokens = Math.floor(budget * 0.35)
  const hereTokens = Math.floor(budget * 0.35)
  const currentTokens = budget - setupTokens - hereTokens

  const block = (index: number): string => {
    const entry = bySection.get(index)
    if (!entry) return ''
    return `[Section: ${labels.get(index) ?? `Section ${index + 1}`}]\n${entry.text}`
  }
  const takeFrom = (indices: number[], tokens: number, from: 'start' | 'end'): { text: string; used: number[] } => {
    const out: string[] = []
    const used: number[] = []
    let spent = 0
    const ordered = from === 'start' ? indices : [...indices].reverse()
    for (const index of ordered) {
      const body = block(index)
      const cost = estimateTokens(body)
      if (spent + cost > tokens) {
        if (tokens - spent > 200) {
          const chars = Math.floor((tokens - spent) * 3.4)
          out.push(`${body.slice(0, chars)}\n[section shortened to fit the model's context]`)
          used.push(index)
        }
        break
      }
      out.push(body)
      used.push(index)
      spent += cost
    }
    return { text: out.join('\n\n'), used }
  }

  // the current section is cut at the reader's position — the unread end of
  // the chapter must not reach the model in spoiler-free mode either (a recap
  // that includes the ending of the chapter being read is a leak)
  let partialLastSection = false
  let partialCutChars: number | undefined
  const currentEntry = bySection.get(currentSection)
  let currentText = currentEntry?.text ?? ''
  if (!options.allowSpoilers && currentEntry && options.sectionFraction != null) {
    const fraction = Math.max(0, Math.min(1, options.sectionFraction))
    const cutAt = Math.floor(currentEntry.charEnd * fraction)
    if (cutAt > 0 && cutAt < currentEntry.charEnd) {
      // the chunks are ordered, so the cut lands on a chunk boundary
      const chunkRows = rows.filter(row => row.section_index === currentSection)
      let seen = 0
      const kept: string[] = []
      for (const chunk of chunkRows) {
        if (seen >= cutAt) break
        kept.push(chunk.text)
        seen += chunk.text.length + 1
      }
      currentText = kept.join('\n')
      partialLastSection = true
      partialCutChars = currentText.length
    }
  }

  // the current section is served by the separately-cut block below — every
  // other takeFrom must exclude it, or the uncut text would ride in anyway
  const others = read.filter(index => index !== currentSection)
  const setup = takeFrom(others, setupTokens, 'start')
  const here = takeFrom(others, hereTokens, 'end')
  // the current block gets what is left of the budget, and says so when it
  // did not fit (the same marker the other takeFrom calls leave)
  const currentTokensCost = estimateTokens(currentText)
  const current = currentText
    ? (currentTokensCost <= currentTokens
      ? currentText
      : currentTokens > 200
        ? `${currentText.slice(0, Math.floor(currentTokens * 3.4))}\n[section shortened to fit the model's context]`
        : '')
    : ''

  const parts = [setup.text, here.text, current].filter(Boolean)
  if (!parts.length) return null
  const used = [...new Set([...setup.used, ...here.used, ...(current ? [currentSection] : [])])].sort((a, b) => a - b)

  return {
    text: parts.join('\n\n'),
    sectionsUsed: used.map(index => index + 1),
    totalSections,
    coverage: 'sampled',
    partialLastSection,
    truncated: true,
    partialCutChars,
  }
}

export interface SummarySourceSelection {
  /** the text the model will see */
  text: string
  /** which sections it covers (1-based, as the reader sees them) */
  sectionsUsed: number[]
  /** how many sections the book has in total */
  totalSections: number
  /** complete: every allowed section; sampled: only what fitted */
  coverage: 'complete' | 'sampled'
  /** the last section was cut at the reader's position */
  partialLastSection: boolean
  /** the source was shortened to fit the model's window */
  truncated: boolean
  /** how long the cut current-section text was — a cache key carries it so
   *  two readers at different depths of the same chapter never share (and
   *  so never leak across) a cached answer */
  partialCutChars?: number
}

export interface SummarySourceOptions {
  /** the reader's current section (0-based) */
  currentSection: number
  /** how far through the current section the reader is (0..1) */
  sectionFraction?: number
  /** the reader allows the whole book to be summarised */
  allowSpoilers: boolean
  /** the input budget for this model, in tokens */
  maxInputTokens: number
  /** the whole book, or only what the reader has reached */
  scope: 'chapter' | 'book'
  /** the chapter being summarised (label) */
  chapter?: string
}

const sectionLabel = (labels: Map<number, string>, index: number): string =>
  labels.get(index)?.trim() || `Section ${index + 1}`

/** Build the summary source from the index, gated by the reader's position.
 *  Returns null when the book is not indexed — the caller then decides
 *  whether to accept the reader's own text (only when spoilers are allowed). */
export function selectSummarySource(
  bookId: string,
  options: SummarySourceOptions,
): SummarySourceSelection | null {
  const db = getDb()
  const meta = db.getIndexMeta(bookId)
  if (!meta?.chunk_count || meta.format_version !== AI_INDEX_FORMAT_VERSION) return null

  const rows = db.getChunksForSections(bookId, 0, 1_000_000)
  if (!rows.length) return null

  const bySection = new Map<number, { chapter: string; text: string; charEnd: number }>()
  for (const row of rows) {
    const entry = bySection.get(row.section_index) ?? { chapter: row.chapter, text: '', charEnd: 0 }
    entry.text += (entry.text ? '\n' : '') + row.text
    entry.charEnd = Math.max(entry.charEnd, row.char_end)
    bySection.set(row.section_index, entry)
  }
  const totalSections = bySection.size
  const labels = new Map<number, string>()
  for (const [index, entry] of bySection) labels.set(index, entry.chapter)
  const currentSection = Math.max(0, Math.min(options.currentSection, totalSections - 1))

  // which sections may be summarised at all
  let allowed: number[]
  if (options.scope === 'chapter') {
    allowed = [currentSection]
  } else if (options.allowSpoilers) {
    allowed = [...bySection.keys()].sort((a, b) => a - b)
  } else {
    allowed = [...bySection.keys()].filter(index => index <= currentSection).sort((a, b) => a - b)
  }
  if (!allowed.length) return null

  // the current section is cut at the reader's position, so the unread end
  // of the chapter does not leak
  let partialLastSection = false
  let partialCutChars: number | undefined
  const blocks: { index: number; text: string }[] = []
  for (const index of allowed) {
    const entry = bySection.get(index)
    if (!entry) continue
    let text = entry.text
    if (!options.allowSpoilers && index === currentSection && options.sectionFraction != null) {
      const fraction = Math.max(0, Math.min(1, options.sectionFraction))
      const cutAt = Math.floor(entry.charEnd * fraction)
      if (cutAt > 0 && cutAt < entry.charEnd) {
        partialLastSection = true
        // the chunks are ordered, so the cut lands on a chunk boundary
        const chunkRows = rows.filter(row => row.section_index === index)
        let seen = 0
        const kept: string[] = []
        for (const chunk of chunkRows) {
          if (seen >= cutAt) break
          kept.push(chunk.text)
          seen += chunk.text.length + 1
        }
        text = kept.join('\n')
        partialCutChars = text.length
      }
    }
    blocks.push({ index, text })
  }
  if (!blocks.length) return null

  // fit the blocks into the model's window: the section the reader is in
  // comes FIRST (recency matters more than the opening), then the earlier
  // ones newest-first — but the text itself is handed over in book order
  const ordered = options.allowSpoilers
    ? blocks
    : [...blocks].sort((a, b) => {
      if (a.index === currentSection) return -1
      if (b.index === currentSection) return 1
      return b.index - a.index
    })

  const used: number[] = []
  const parts: { index: number; body: string }[] = []
  let usedTokens = 0
  let truncated = false
  for (const block of ordered) {
    const label = sectionLabel(labels, block.index)
    const body = `[Section: ${label}]\n${block.text}`
    const tokens = estimateTokens(body)
    if (usedTokens + tokens > options.maxInputTokens) {
      // keep a part of this block rather than dropping the section entirely
      const room = options.maxInputTokens - usedTokens
      if (room > 200) {
        const chars = Math.floor(room * 3.4)
        parts.push({ index: block.index, body: `${body.slice(0, chars)}\n[section shortened to fit the model's context]` })
        used.push(block.index + 1)
      }
      truncated = true
      break
    }
    parts.push({ index: block.index, body })
    used.push(block.index + 1)
    usedTokens += tokens
  }
  if (!parts.length) return null
  parts.sort((a, b) => a.index - b.index)

  return {
    text: parts.map(part => part.body).join('\n\n'),
    sectionsUsed: used.sort((a, b) => a - b),
    totalSections,
    coverage: truncated || used.length < allowed.length ? 'sampled' : 'complete',
    partialLastSection,
    truncated,
    partialCutChars,
  }
}
