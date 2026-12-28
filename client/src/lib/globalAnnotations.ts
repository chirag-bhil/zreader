/* Global annotations ("apply to every occurrence") — ported from Readest's
   globalAnnotations.ts. A global annotation fans out one overlay per text
   occurrence in every section it appears in. Synthetic keys (${cfi}#g${i})
   are never valid CFIs, so they can't collide with real anchors. */

const SYNTH_MARKER = '#g'

export const isSyntheticGlobalValue = (value: string): boolean =>
  value.includes(SYNTH_MARKER)

export const sourceCfiFromSyntheticValue = (value: string): string => {
  const idx = value.indexOf(SYNTH_MARKER)
  return idx === -1 ? value : value.slice(0, idx)
}

const makeSyntheticValue = (cfi: string, sectionIndex: number, occurrence: number): string =>
  `${cfi}${SYNTH_MARKER}${sectionIndex}-${occurrence}`

const stripRuby = (s: string): string => s.replace(/<r[tp]>[\s\S]*?<\/r[tp]>/g, '')

// CJK selections that captured inline furigana: 「漢かん字じ」 → 「漢字」
const collapseInlineFurigana = (s: string): string =>
  s.replace(
    /([\u3400-\u9fff\uF900-\uFAFF])[\u3041-\u309F\u30A0-\u30FF]+(?=[\u3400-\u9fff\uF900-\uFAFF])/g,
    '$1',
  )

/** every Range in doc whose text equals `text` (exact match, with ruby and
 *  furigana fallback passes — never highlights text it didn't actually
 *  match; false negatives are silently dropped) */
export function findTextRanges(doc: Document, text: string): Range[] {
  if (!text) return []
  const root = doc.body ?? doc.documentElement
  if (!root) return []

  const buildWalker = (): TreeWalker =>
    doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: node => {
        let p: Node | null = node.parentNode
        while (p) {
          if (p.nodeType === Node.ELEMENT_NODE) {
            const tag = (p as Element).tagName.toLowerCase()
            if (tag === 'rt' || tag === 'rp' || tag === 'script' || tag === 'style') {
              return NodeFilter.FILTER_REJECT
            }
          }
          p = p.parentNode
        }
        return NodeFilter.FILTER_ACCEPT
      },
    })

  const tryWith = (needle: string): Range[] => {
    if (!needle) return []
    const ranges: Range[] = []
    const walker = buildWalker()
    let node: Node | null
    while ((node = walker.nextNode())) {
      const data = (node as Text).data
      if (!data) continue
      let from = 0
      while (from <= data.length - needle.length) {
        const i = data.indexOf(needle, from)
        if (i === -1) break
        const range = doc.createRange()
        try {
          range.setStart(node, i)
          range.setEnd(node, i + needle.length)
        } catch {
          from = i + Math.max(needle.length, 1)
          continue
        }
        ranges.push(range)
        from = i + Math.max(needle.length, 1)
      }
    }
    return ranges
  }

  const exact = tryWith(text)
  if (exact.length) return exact
  const ruby = tryWith(stripRuby(text))
  if (ruby.length) return ruby
  return tryWith(collapseInlineFurigana(text))
}

export interface GlobalMatch {
  key: string
  range: Range
}

/** all occurrences of a global annotation's text inside one section doc */
export function findGlobalMatches(
  doc: Document,
  cfi: string,
  sectionIndex: number,
  text: string,
  cap = 200,
): GlobalMatch[] {
  return findTextRanges(doc, text)
    .slice(0, cap)
    .map((range, i) => ({ key: makeSyntheticValue(cfi, sectionIndex, i), range }))
}
