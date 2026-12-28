import { Router, json } from 'express'
import { createHash } from 'node:crypto'
import { AI_INDEX_FORMAT_VERSION, getDb } from './db.ts'

/* Book index for the AI assistant: the client (which can render ANY format
   via foliate) walks the book's sections and pushes their text here; the
   server chunks it and stores it in an FTS5 full-text index. Retrieval is
   position-gated so the assistant stays spoiler-free by default. */

const CHUNK_SIZE = 700
const CHUNK_OVERLAP = 80
const MAX_CHUNKS_PER_BOOK = 12_000
const MAX_SECTION_CHARS = 400_000

export interface IncomingSection {
  index: number
  label?: string
  text: string
}

export interface Chunk {
  section_index: number
  chapter: string
  chunk_index: number
  char_start: number
  char_end: number
  text: string
}

const clean = (value: string): string => value
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  .replace(/[ \t]+/g, ' ')
  .replace(/\s*\n\s*/g, '\n')
  .trim()

function splitLongUnit(text: string, max: number): string[] {
  if (text.length <= max) return [text]
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max)
    if (cut <= 0) cut = max
    out.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
    if (!rest) break
  }
  if (rest) out.push(rest)
  return out.filter(Boolean)
}

/** split one section's text into paragraph-boundary chunks with overlap */
export function chunkText(
  text: string,
  sectionIndex: number,
  chapter: string,
): Chunk[] {
  const cleanText = clean(text)
  if (cleanText.length < 40) return []
  const rawParagraphs = cleanText.split(/\n+/).map(s => s.trim()).filter(Boolean)
  const paragraphs: string[] = []
  for (const p of rawParagraphs) {
    if (p.length <= CHUNK_SIZE) paragraphs.push(p)
    else paragraphs.push(...splitLongUnit(p, CHUNK_SIZE))
  }
  if (!paragraphs.length) return []
  const chunks: Chunk[] = []
  let current = ''
  let currentStart = 0
  let cursor = 0
  let chunkIndex = 0

  const flush = (end: number) => {
    const body = current.trim()
    if (body.length >= 40) {
      chunks.push({
        section_index: sectionIndex,
        chapter,
        chunk_index: chunkIndex++,
        char_start: currentStart,
        char_end: end,
        text: body.slice(0, CHUNK_SIZE + 200),
      })
    }
  }

  for (const paragraph of paragraphs) {
    const paraStart = cursor
    cursor += paragraph.length + 1
    if (current && current.length + paragraph.length + 1 > CHUNK_SIZE) {
      flush(paraStart)
      // overlap: keep the tail of the previous chunk as the head of the next
      const tail = current.slice(-CHUNK_OVERLAP)
      currentStart = Math.max(0, paraStart - tail.length)
      current = `${tail} ${paragraph}`
    } else {
      current = current ? `${current} ${paragraph}` : paragraph
    }
    if (chunks.length >= MAX_CHUNKS_PER_BOOK) break
  }
  flush(cursor)
  return chunks
}

export function hashSections(sections: { index: number; text: string }[]): string {
  const hash = createHash('sha256')
  for (const s of sections) {
    hash.update(`${s.index}:${clean(s.text).length}:`)
  }
  hash.update(sections.map(s => clean(s.text)).join('\n\u0000\n'))
  return hash.digest('hex').slice(0, 16)
}

export function buildIndex(sections: IncomingSection[]): {
  chunks: Chunk[]
  contentHash: string
  totalChars: number
  truncated: boolean
} {
  const cleaned = sections
    .map(s => ({ index: s.index, label: clean(s.label ?? ''), text: clean(s.text) }))
    .filter(s => s.text)
    .sort((a, b) => a.index - b.index)
  const contentHash = hashSections(cleaned)
  const chunks: Chunk[] = []
  let totalChars = 0
  let truncated = false
  for (const section of cleaned) {
    let text = section.text
    if (text.length > MAX_SECTION_CHARS) {
      text = text.slice(0, MAX_SECTION_CHARS)
      truncated = true
    }
    totalChars += text.length
    if (chunks.length >= MAX_CHUNKS_PER_BOOK) { truncated = true; break }
    const heading = section.label || `Section ${section.index + 1}`
    const textForChunk = heading && !text.startsWith(`[${heading}]`) ? `[${heading}]\n${text}` : text
    chunks.push(...chunkText(textForChunk, section.index, heading))
  }
  return { chunks, contentHash, totalChars, truncated }
}

export interface RetrievalQuery {
  /** reader's current section — position gate for spoiler-free mode */
  currentSection: number
  /** attached passage location: retrieval centres on it when present */
  attachSection?: number
  attachChar?: number
  /** fraction through the attached section when no exact character offset is available */
  attachFraction?: number
  spoilerFree: boolean
}

export interface RetrievedPassage {
  section_index: number
  chapter: string
  char_start: number
  char_end: number
  text: string
  /** why this passage was picked (shown to the model, useful for citations) */
  reason: string
}

export function estimateSectionChar(bookId: string, sectionIndex: number, fraction: number | undefined): number {
  if (fraction == null || !Number.isFinite(fraction)) return 0
  const rows = getDb().getChunksForSections(bookId, sectionIndex, sectionIndex)
  const end = rows.reduce((max, row) => Math.max(max, row.char_end), 0)
  return Math.round(end * Math.max(0, Math.min(1, fraction)))
}

/** retrieve the context the assistant needs for one message: keyword hits
 *  (FTS5) + proximity passages around an attached selection, position-gated. */
export function retrievePassages(
  bookId: string,
  query: string,
  opts: RetrievalQuery,
): RetrievedPassage[] {
  const db = getDb()
  const { currentSection, attachSection, attachChar, attachFraction, spoilerFree } = opts
  const gate = (section: number): boolean => spoilerFree ? section <= currentSection : true

  const passages: RetrievedPassage[] = []
  const seen = new Set<string>()
  const push = (row: { section_index: number; chapter: string; char_start: number; char_end: number; text: string }, reason: string) => {
    const key = `${row.section_index}:${row.char_start}`
    if (seen.has(key) || !gate(row.section_index)) return
    seen.add(key)
    passages.push({ ...row, reason })
  }

  // 1. proximity around the attached passage — the "full picture" retrieval
  if (attachSection != null) {
    const position = attachChar ?? estimateSectionChar(bookId, attachSection, attachFraction)
    const rows = db.getChunksAround(bookId, attachSection, position)
    for (const row of rows) push(row, 'surrounds the attached passage')
  }

  // 2. keyword retrieval for the question
  if (query.trim()) {
    for (const row of db.searchBookChunks(bookId, query, 12)) {
      push(row, `matches the question (in ${row.chapter})`)
    }
  }

  // 3. fallback: when nothing matched (or no query), give the model the
  //    reader's current chapter so it can still ground the answer
  if (!passages.length) {
    const position = estimateSectionChar(bookId, currentSection, attachFraction)
    const rows = db.getChunksAround(bookId, currentSection, position, 3, 6, 8)
    for (const row of rows) push(row, "the reader's current position")
  }

  // prefer question hits first (most relevant), then keep order stable
  return passages
    .sort((a, b) => (a.reason.startsWith('matches') ? 0 : 1) - (b.reason.startsWith('matches') ? 0 : 1))
    .slice(0, 12)
}

/** whole-chapter text for the read_chapter tool (position-gated) */
export function getChapterText(
  bookId: string,
  sectionIndex: number,
  spoilerFree: boolean,
  currentSection: number,
): { chapter: string; text: string } | null {
  if (spoilerFree && sectionIndex > currentSection) return null
  const rows = getDb().getChunksForSections(bookId, sectionIndex, sectionIndex)
  if (!rows.length) return null
  const text = rows.map(r => r.text).join('\n\n')
  return { chapter: rows[0]!.chapter, text }
}

export function aiIndexRouter() {
  const router = Router()

  // whole books travel in this request — raise the json body limit for it
  const indexBody = json({ limit: '24mb' })

  router.get('/ai/index/:bookId', (req, res) => {
    const bookId = req.params.bookId
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    const meta = getDb().getIndexMeta(bookId)
    res.json({
      indexed: meta?.format_version === AI_INDEX_FORMAT_VERSION,
      contentHash: meta?.content_hash ?? null,
      chunkCount: meta?.chunk_count ?? 0,
      indexedAt: meta?.indexed_at ?? null,
      formatVersion: meta?.format_version ?? 0,
      ...getDb().getBookChunkStats(bookId),
    })
  })

  router.post('/ai/index/:bookId', indexBody, (req, res) => {
    const bookId = req.params.bookId
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    const rawSections = req.body?.sections
    if (!Array.isArray(rawSections) || rawSections.length === 0) {
      return res.status(400).json({ error: 'sections required' })
    }
    const sections: IncomingSection[] = rawSections.slice(0, 4000).map((s: unknown) => {
      const v = s as { index?: unknown; label?: unknown; text?: unknown }
      return {
        index: typeof v.index === 'number' && Number.isSafeInteger(v.index) ? v.index : -1,
        label: typeof v.label === 'string' ? v.label.slice(0, 200) : undefined,
        text: typeof v.text === 'string' ? v.text.slice(0, MAX_SECTION_CHARS + 1000) : '',
      }
    }).filter(s => s.index >= 0 && s.text.trim())
    if (!sections.length) return res.status(400).json({ error: 'no readable sections' })

    const { chunks, contentHash, totalChars, truncated } = buildIndex(sections)
    getDb().replaceBookChunks(bookId, contentHash, chunks, totalChars)
    res.json({
      ok: true,
      contentHash,
      chunkCount: chunks.length,
      totalChars,
      truncated,
    })
  })

  router.delete('/ai/index/:bookId', (req, res) => {
    const bookId = req.params.bookId
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    getDb().clearBookChunks(bookId)
    res.json({ ok: true })
  })

  return router
}
