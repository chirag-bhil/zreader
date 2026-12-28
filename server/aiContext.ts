export const AI_CONTEXT_VERSION = 1 as const

/** shared name normalizer for cast/alias matching across AI modules */
export const normalizeName = (name: string): string => name
  .toLowerCase()
  .replace(/["'’`]/g, '')
  .replace(/[.,;:!?()[\]{}]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

export type AiContextSource = 'selection' | 'reader' | 'manual'

export interface AiChatContext {
  version: typeof AI_CONTEXT_VERSION
  bookId: string
  source: AiContextSource
  chapter?: string
  selection?: string
  paragraph?: string
  visibleText?: string
  sectionIndex?: number
  totalSections?: number
  progressFraction?: number
  /** fraction through the current Foliate section, distinct from the whole-book fraction */
  sectionFraction?: number
}

export type ContextValidation =
  | { ok: true; context: AiChatContext }
  | { ok: false; message: string }

const MAX_SECTION_COUNT = 100_000

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

const integer = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined

const normalizeWhitespace = (value: string): string => value.replace(/\s+/g, ' ').trim()

export function normalizeAiChatContext(raw: unknown, bookId: string): ContextValidation {
  if (raw == null) return { ok: true, context: { version: AI_CONTEXT_VERSION, bookId, source: 'manual' } }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'context must be an object' }
  }

  const value = raw as Record<string, unknown>
  if (value.version != null && value.version !== AI_CONTEXT_VERSION) {
    return { ok: false, message: `unsupported context version: ${String(value.version)}` }
  }
  if (value.bookId != null && value.bookId !== bookId) {
    return { ok: false, message: 'context book does not match the chat book' }
  }

  const source = value.source == null ? undefined : value.source
  if (source != null && source !== 'selection' && source !== 'reader' && source !== 'manual') {
    return { ok: false, message: 'context source is invalid' }
  }

  const selection = text(value.selection, 2_000)
  const paragraphCandidate = text(value.paragraph, 3_000)
  const paragraph = selection && paragraphCandidate
    && normalizeWhitespace(paragraphCandidate).includes(normalizeWhitespace(selection))
    ? paragraphCandidate
    : selection ? undefined : paragraphCandidate

  const totalSections = integer(value.totalSections)
  if (totalSections != null && (totalSections < 1 || totalSections > MAX_SECTION_COUNT)) {
    return { ok: false, message: 'totalSections is outside the supported range' }
  }

  const sectionIndex = integer(value.sectionIndex)
  if (sectionIndex != null && sectionIndex < 0) {
    return { ok: false, message: 'sectionIndex must not be negative' }
  }
  if (sectionIndex != null && totalSections != null && sectionIndex >= totalSections) {
    return { ok: false, message: 'sectionIndex is outside totalSections' }
  }

  let progressFraction: number | undefined
  if (typeof value.progressFraction === 'number' && Number.isFinite(value.progressFraction)) {
    if (value.progressFraction < 0 || value.progressFraction > 1) {
      return { ok: false, message: 'progressFraction must be between 0 and 1' }
    }
    progressFraction = value.progressFraction
  } else if (value.progressFraction != null) {
    return { ok: false, message: 'progressFraction must be a finite number' }
  }

  let sectionFraction: number | undefined
  if (typeof value.sectionFraction === 'number' && Number.isFinite(value.sectionFraction)) {
    if (value.sectionFraction < 0 || value.sectionFraction > 1) {
      return { ok: false, message: 'sectionFraction must be between 0 and 1' }
    }
    sectionFraction = value.sectionFraction
  } else if (value.sectionFraction != null) {
    return { ok: false, message: 'sectionFraction must be a finite number' }
  }

  const normalized: AiChatContext = {
    version: AI_CONTEXT_VERSION,
    bookId,
    source: (source as AiContextSource | undefined) ?? (selection ? 'selection' : 'reader'),
    ...(text(value.chapter, 200) ? { chapter: text(value.chapter, 200) } : {}),
    ...(selection ? { selection } : {}),
    ...(paragraph ? { paragraph } : {}),
    ...(text(value.visibleText, 3_000) ? { visibleText: text(value.visibleText, 3_000) } : {}),
    ...(sectionIndex != null ? { sectionIndex } : {}),
    ...(totalSections != null ? { totalSections } : {}),
    ...(progressFraction != null ? { progressFraction } : {}),
    ...(sectionFraction != null ? { sectionFraction } : {}),
  }
  return { ok: true, context: normalized }
}
