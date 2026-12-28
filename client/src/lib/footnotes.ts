const NUMERIC_MARKER_RE = /^.{0,2}\d+$/

const isNumericMarkerText = (text: string | null | undefined) =>
  text != null && NUMERIC_MARKER_RE.test(text.trim())

const NAV_LIST_SIBLING_THRESHOLD = 2
const MAX_ANCESTOR_DEPTH = 3

const countNumericSiblings = (container: Element, anchor: HTMLAnchorElement) => {
  let count = 0
  for (const link of Array.from(container.querySelectorAll('a'))) {
    if (link === anchor) continue
    if (isNumericMarkerText(link.textContent)) {
      count++
      if (count >= NAV_LIST_SIBLING_THRESHOLD) return count
    }
  }
  return count
}

export const shouldCheckAsFootnote = (anchor: HTMLAnchorElement): boolean => {
  if (!isNumericMarkerText(anchor.textContent)) return false
  let container: Element | null = anchor.parentElement
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && container; depth++) {
    if (countNumericSiblings(container, anchor) >= NAV_LIST_SIBLING_THRESHOLD) {
      return false
    }
    container = container.parentElement
  }
  return true
}

export const FOOTNOTE_CLASSES = ['duokan-footnote', 'footnote-link', 'footnote']

/* The markup a well-formed EPUB actually uses: EPUB 3 `epub:type="noteref"`
   and the DPUB-ARIA `role="doc-noteref"`. Plenty of real books (Calibre
   exports, e.g. Atomic Habits) mark every reference with these and a
   non-numeric glyph like `*` — so the class/numeric heuristics below miss
   them entirely and the note never opens. `getAttribute` (unlike
   `querySelector`) needs no escaping for the colon in `epub:type`. */
const hasNoterefSemantics = (anchor: HTMLAnchorElement): boolean => {
  const type = anchor.getAttribute('epub:type')
  if (type && type.split(/\s+/).some(t => t === 'noteref' || t === 'footnote')) return true
  return anchor.getAttribute('role') === 'doc-noteref'
}

export const isFootnoteLink = (anchor: HTMLAnchorElement): boolean =>
  FOOTNOTE_CLASSES.some(c => anchor.classList.contains(c))
  || hasNoterefSemantics(anchor)
  || shouldCheckAsFootnote(anchor)
