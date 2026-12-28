import type { FolViewElement } from './foliate'

export interface TTSSentence {
  text: string
  range: Range
}

export interface TTSBlock {
  range: Range
  sentences: TTSSentence[]
}

export interface TTSWord {
  text: string
  range: Range
}

/**
 * Order-preserving buffer for the parallel synthesis workers.
 *
 * Synthesis requests complete out of order (two workers, variable Edge
 * latency, one connection may rotate while the sibling answers). The audio
 * clock, however, is strictly sequential: the chunk scheduled first plays
 * first. Handing chunks to the scheduler in completion order therefore played
 * sentence 7 before 6 and 6 after it — the "jumps to another paragraph and
 * comes back" report. This buffer releases chunks strictly by sentence index:
 * a completed later chunk waits until every earlier index is either ready or
 * has failed.
 */
export class OrderedChunkQueue<T> {
  private ready = new Map<number, T>()
  private failed = new Set<number>()
  private next: number

  constructor(start = 0) {
    this.next = start
  }

  /** lowest sentence index not released yet */
  get nextIndex(): number {
    return this.next
  }

  /** chunks completed but not yet released (plus skipped placeholders) */
  get pending(): number {
    return this.ready.size + this.failed.size
  }

  reset(start = 0): void {
    this.ready.clear()
    this.failed.clear()
    this.next = start
  }

  /** a worker finished chunk `index`; entries before `next` are stale */
  push(index: number, chunk: T): void {
    if (index < this.next) return
    this.ready.set(index, chunk)
  }

  /** synthesis for `index` gave up — skip it instead of blocking the queue */
  fail(index: number): void {
    if (index < this.next) return
    this.failed.add(index)
  }

  /** release every chunk that is next in reading order */
  take(): { index: number; chunk: T }[] {
    const out: { index: number; chunk: T }[] = []
    for (;;) {
      const chunk = this.ready.get(this.next)
      if (chunk !== undefined) {
        this.ready.delete(this.next)
        out.push({ index: this.next, chunk })
        this.next++
        continue
      }
      if (this.failed.delete(this.next)) {
        this.next++
        continue
      }
      return out
    }
  }
}

const BLOCK_TAGS = new Set([
  'article', 'aside', 'audio', 'blockquote', 'caption',
  'details', 'dialog', 'div', 'dl', 'dt', 'dd',
  'figure', 'footer', 'form', 'figcaption',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li',
  'main', 'math', 'nav', 'ol', 'p', 'pre', 'section', 'tr',
])

export function sentencesInRange(range: Range, lang: string): TTSSentence[] {
  const doc = range.startContainer.ownerDocument
  if (!doc) return []
  const root = range.commonAncestorContainer

  const nodes: Text[] = []
  const starts: number[] = []
  const lens: number[] = []
  const push = (t: Text, from: number, to: number) => {
    if (to <= from) return
    if (!t.data.slice(from, to).trim()) return
    starts.push(from)
    lens.push(to - from)
    nodes.push(t)
  }

  if (root.nodeType === Node.TEXT_NODE) {
    push(root as Text, range.startOffset, range.endOffset)
  } else {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const t = node as Text
      if (!range.intersectsNode(t)) continue
      const from = t === range.startContainer ? range.startOffset : 0
      const to = t === range.endContainer ? range.endOffset : t.data.length
      push(t, from, to)
    }
  }
  if (!nodes.length) return []

  const text = nodes.map((n, i) => n.data.slice(starts[i]!, starts[i]! + lens[i]!)).join('')

  const nodeOf = (pos: number): { node: Text; offset: number } => {
    let acc = 0
    for (let i = 0; i < nodes.length; i++) {
      const len = lens[i]!
      if (pos < acc + len) return { node: nodes[i]!, offset: starts[i]! + (pos - acc) }
      acc += len
    }
    const last = nodes[nodes.length - 1]!
    return { node: last, offset: starts[nodes.length - 1]! + lens[nodes.length - 1]! }
  }

  let segmenter: Intl.Segmenter
  try {
    segmenter = new Intl.Segmenter(lang || 'en', { granularity: 'sentence' })
  } catch {
    segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  }

  // Intl.Segmenter splits at .!? even INSIDE quoted speech — "Bust 'em! " /
  // "Bust 'em!" " becomes two sentences and the phrase gets read twice.
  // Merge segments while a double-quote (straight or curly) is open; only
  // split once quotes are balanced again. (Single curly ’ stays a
  // contraction apostrophe and never toggles.)
  //
  // It ALSO treats a newline as a sentence boundary. Ebook sources are full
  // of hard line wraps ("...in the United States,\n"), and splitting there
  // made every wrapped line its own sentence: a separate synth request plus
  // a sentence gap after each comma — the "TTS keeps stopping mid-sentence"
  // complaint. Only flush on real sentence punctuation; a wrap keeps merging.
  const out: TTSSentence[] = []
  let quoteOpen = false
  let mergedText = ''
  let mergedStart = 0
  // a merged run must stay under the synth endpoint's 4000-char limit — a
  // paragraph with no sentence punctuation (table of contents, verse) would
  // otherwise grow until the server rejects it with 'text too long'
  const MAX_CHARS = 3500
  const flush = (relEnd: number) => {
    const raw = mergedText.slice(0, relEnd)
    const t = raw.trim()
    if (t) {
      const start = nodeOf(mergedStart)
      const end = nodeOf(mergedStart + raw.length)
      const r = doc.createRange()
      r.setStart(start.node, start.offset)
      r.setEnd(end.node, end.offset)
      out.push({ text: t, range: r })
    }
    mergedStart += relEnd
    mergedText = mergedText.slice(relEnd)
  }
  // Intl.Segmenter can yield a whole unpunctuated paragraph as ONE segment,
  // so a single cut isn't enough — keep cutting until the remainder fits
  const flushOverlong = () => {
    while (mergedText.length > MAX_CHARS) {
      const cut = mergedText.lastIndexOf(' ', MAX_CHARS)
      flush(cut > 0 ? cut : MAX_CHARS)
    }
  }
  for (const seg of segmenter.segment(text)) {
    if (!mergedText) mergedStart = seg.index
    mergedText += seg.segment
    for (const ch of seg.segment) {
      if (ch === '"' || ch === '\u201C' || ch === '\u201D') quoteOpen = !quoteOpen
    }
    if (!quoteOpen && endsSentence(mergedText)) flush(mergedText.length)
    else flushOverlong()
  }
  flushOverlong()
  if (mergedText.trim()) flush(mergedText.length)
  return out
}

// a real sentence end: . ! ? … (and their CJK forms), optionally followed by
// closing quotes/brackets — anything else (a line wrap, a comma) keeps the
// sentence running
const SENTENCE_END_RE = /[.!?…。！？][\])}"'”’\u201D]*$/
const endsSentence = (text: string): boolean => SENTENCE_END_RE.test(text.trim())

// Paragraph-level blocks (Readest/foliate getBlocks): ranges that end before
// the next block-level element. prev/next TTS navigation steps these blocks.
export function buildBlocks(doc: Document, lang: string): TTSBlock[] {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT)
  const blocks: TTSBlock[] = []
  let last: Range | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const name = (node as Element).tagName.toLowerCase()
    if (BLOCK_TAGS.has(name)) {
      if (last) {
        last.setEndBefore(node)
        const sentences = sentencesInRange(last, lang)
        if (sentences.length) blocks.push({ range: last, sentences })
      }
      last = doc.createRange()
      last.setStart(node, 0)
    }
  }
  if (!last) {
    last = doc.createRange()
    last.setStart(doc.body.firstChild ?? doc.body, 0)
  }
  last.setEndAfter(doc.body.lastChild ?? doc.body)
  const sentences = sentencesInRange(last, lang)
  if (sentences.length) blocks.push({ range: last, sentences })
  return blocks
}

const WORD_RE = /[\p{L}\p{N}]+(?:['’\u2019-][\p{L}\p{N}]+)*/gu

// Readest parity (TTSPlayerSheet scaleGap port): when the playback RATE
// changes, Readest rescales the STORED gap settings from the defaults with
// a sub-linear power law (rate^0.6) and keeps two decimals — sub-second
// gaps rounded to a whole number floor to 0 and silently remove the pauses
// (Readest #5414)
export function ttsGapSec(baseSec: number, ratePct: number): number {
  const rate = Math.max(10, ratePct) / 100
  return Math.round((baseSec / Math.pow(rate, 0.6)) * 100) / 100
}

// Readest parity (BufferedTTSClient `gapSec: this.#sentenceGapSec / rate`
// and TTSController `#delayParagraphGap: #paragraphGapSec / ttsRate`):
// at playback the STORED gap is divided by the rate — pauses shrink
// linearly with speed so they stay proportional to the voice. Combined with
// the rate-change rescale above, the effective pause is default/rate^1.6,
// exactly Readest's
export function ttsPlaybackGap(storedSec: number, ratePct: number): number {
  return storedSec / (Math.max(10, ratePct) / 100)
}

// Readest parity (gap.ts #6412): a question, exclamation or trailing-off
// ellipsis gets a longer pause than a period, the way a narrator lets it
// land. Closing quotes and brackets are skipped so `"Really?"` still counts.
// The factor applies to the already rate-scaled gap, so it shrinks with the
// rate like the gap itself.
const EMPHATIC_END_RE = /(?:[?!…‽？！]|\.\.\.)["'”’»›)\]}）」』》\s]*$/u
export function emphaticGapFactor(text: string): number {
  return EMPHATIC_END_RE.test(text) ? 2 : 1
}

// Readest parity (BufferedTTSClient #synthesizeWithRetry): synthesis fails
// intermittently — network blips, Edge dropping a pooled socket — and one
// failed request must not cost the listener a sentence (a skipped sentence
// is missing words, which reads as "breaking"). Retry a few times with a
// short backoff before giving up; an aborted signal ends the retries.
export async function retrySynthesis<T>(
  attempt: (n: number) => Promise<T>,
  tries = 3,
  backoffMs = (n: number) => 250 * n,
  signal?: AbortSignal,
): Promise<T> {
  let lastErr: unknown
  for (let n = 1; n <= tries; n++) {
    if (signal?.aborted) throw lastErr ?? new Error('aborted')
    try {
      return await attempt(n)
    } catch (err) {
      lastErr = err
      if (signal?.aborted) throw err
      if (n < tries) await new Promise(r => setTimeout(r, backoffMs(n)))
    }
  }
  throw lastErr
}

// find the sentence a point falls in, or the next sentence when the point
// sits in the whitespace between sentences. Used by "read aloud" (start at
// the top of the current page) and "read from here" (start at the selection).
//
// Range.compareBoundaryPoints is UNRELIABLE inside foliate's section docs
// (Chrome builds them as XMLDocument, where how=1 and how=3 are swapped), so
// containment is decided with compareDocumentPosition, which is exact
// everywhere. Returns -1 when the point belongs to a different document
// (e.g. a selection captured before a restyle replaced the section doc).
export function findSentenceAtPoint(
  sentences: TTSSentence[],
  node: Node | null,
  offset: number,
): number {
  if (!sentences.length || !node) return -1
  const doc = sentences[0]!.range.startContainer.ownerDocument
  if (!doc || (node !== doc && node.ownerDocument !== doc)) return -1
  // ranges include the whitespace that follows a sentence, so the end is
  // exclusive: a point exactly on the boundary belongs to the NEXT sentence.
  // Without that, a page whose first character starts a sentence would begin
  // one sentence early (the last one of the previous page).
  let last = -1
  for (let i = 0; i < sentences.length; i++) {
    const range = sentences[i]!.range
    const end = range.endContainer
    const endAfterPoint = end === node
      ? range.endOffset > offset
      : (node.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    if (endAfterPoint) return i
    last = i
  }
  // a point at the very end of the section is inside the last sentence
  return last
}

// first sentence at the top of a visible page (foliate's relocate range)
export function findSentenceAtPage(sentences: TTSSentence[], page: Range | null): number {
  if (!page) return -1
  return findSentenceAtPoint(sentences, page.startContainer, page.startOffset)
}

// last-resort re-anchor for "read from selection": the captured range can
// point into a section doc that was replaced between selection and play
// (restyle/reload), so no sentence range contains it — match by text
// instead of silently starting at the section's first sentence.
export function findSentenceByText(sentences: TTSSentence[], selectedText: string): number {
  const q = selectedText.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!q) return -1
  const probes: string[] = [q]
  if (q.length > 12) probes.push(q.slice(0, Math.ceil(q.length / 2)))
  const firstWord = q.split(/\s+/)[0]
  if (firstWord && firstWord.length >= 3 && firstWord !== q) probes.push(firstWord)
  for (const probe of probes) {
    const idx = sentences.findIndex(s => {
      const t = s.text.replace(/\s+/g, ' ').trim()
      return t.includes(probe) || (probe.length > 12 && probe.includes(t))
    })
    if (idx >= 0) return idx
  }
  return -1
}

export function buildWordRanges(sentence: TTSSentence): TTSWord[] {
  const { range } = sentence
  const doc = range.startContainer.ownerDocument
  if (!doc) return []
  const text = range.toString()
  const matches = Array.from(text.matchAll(WORD_RE))

  const positions: { node: Text; offset: number }[] = []
  const root = range.commonAncestorContainer
  if (root.nodeType === Node.TEXT_NODE) {
    const from = range.startOffset
    const to = range.endOffset
    for (let i = from; i < to; i++) positions.push({ node: root as Text, offset: i })
  } else {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const t = node as Text
      if (!range.intersectsNode(t)) continue
      const from = t === range.startContainer ? range.startOffset : 0
      const to = t === range.endContainer ? range.endOffset : t.data.length
      for (let i = from; i < to; i++) positions.push({ node: t, offset: i })
    }
  }

  const words: TTSWord[] = []
  for (const m of matches) {
    if (m.index == null) continue
    const s = positions[m.index]
    const e = positions[m.index + m[0].length - 1]
    if (!s || !e) continue
    const r = doc.createRange()
    r.setStart(s.node, s.offset)
    r.setEnd(e.node, e.offset + 1)
    words.push({ text: m[0], range: r })
  }
  return words
}

export function buildSentences(doc: Document, lang: string): TTSSentence[] {
  const range = doc.createRange()
  range.selectNodeContents(doc.body)
  return sentencesInRange(range, lang)
}

// load a section document, navigating the view when the section isn't loaded
// yet (used by RSVP/paragraph modes; mirrors useTTS's internal loader)
export async function loadSectionDoc(
  view: FolViewElement | null,
  index: number,
): Promise<Document | null> {
  if (!view) return null
  const existing = view.renderer?.getContents().find(c => c.index === index)
  if (existing?.doc) return existing.doc
  if (!view.book?.sections?.[index]) return null
  await view.goTo(index)
  for (let i = 0; i < 200; i++) {
    const item = view.renderer?.getContents().find(c => c.index === index)
    if (item?.doc) return item.doc
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return null
}
