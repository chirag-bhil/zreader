import type { AiChatContext } from '../api'

const SEMANTIC_BLOCKS = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, dd, dt, pre, td, th'

export const normalizeContextText = (value: string): string => value.replace(/\s+/g, ' ').trim()

export function paragraphForSelection(range: Range, maxLength = 3_000): string {
  const selection = normalizeContextText(range.toString())
  if (!selection) return ''
  const node = range.startContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  const block = element?.closest(SEMANTIC_BLOCKS)
  const paragraph = normalizeContextText(block?.textContent ?? '')
  if (!paragraph || !paragraph.includes(selection)) return selection.slice(0, maxLength)
  if (paragraph.length <= maxLength) return paragraph

  const selectionStart = paragraph.indexOf(selection)
  const start = Math.max(0, Math.min(selectionStart, paragraph.length - maxLength))
  const end = Math.min(paragraph.length, start + maxLength)
  return paragraph.slice(start, end)
}

/** context for the dictionary lookup: the selected block PLUS the adjacent
 *  ones (±1) so idioms and references that span paragraphs stay explainable */
export function extendedParagraphForSelection(range: Range, maxLength = 6_000): string {
  const node = range.startContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  const block = element?.closest(SEMANTIC_BLOCKS)
  if (!block) return paragraphForSelection(range, maxLength)
  const parent = block.parentElement
  const siblings = parent ? Array.from(parent.children).filter(c => c.matches(SEMANTIC_BLOCKS)) : [block]
  const position = siblings.indexOf(block)
  if (position === -1) return paragraphForSelection(range, maxLength)
  const parts = [
    siblings[position - 1]?.textContent ?? '',
    block.textContent ?? '',
    siblings[position + 1]?.textContent ?? '',
  ]
  const merged = normalizeContextText(parts.filter(Boolean).join(' '))
  if (!merged.includes(normalizeContextText(range.toString()))) {
    return paragraphForSelection(range, maxLength)
  }
  return merged.slice(0, maxLength)
}

export function buildSelectionContext(
  range: Range,
  metadata: Omit<AiChatContext, 'version' | 'bookId' | 'source' | 'selection' | 'paragraph'> & {
    bookId: string
  },
): AiChatContext | null {
  const selection = normalizeContextText(range.toString())
  if (!selection) return null
  return {
    version: 1,
    bookId: metadata.bookId,
    source: 'selection',
    selection: selection.slice(0, 2_000),
    paragraph: extendedParagraphForSelection(range),
    ...(metadata.chapter ? { chapter: metadata.chapter } : {}),
    ...(metadata.sectionIndex != null ? { sectionIndex: metadata.sectionIndex } : {}),
    ...(metadata.totalSections != null ? { totalSections: metadata.totalSections } : {}),
    ...(metadata.progressFraction != null ? { progressFraction: metadata.progressFraction } : {}),
    ...(metadata.sectionFraction != null ? { sectionFraction: metadata.sectionFraction } : {}),
  }
}
