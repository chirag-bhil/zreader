export interface ReadingProgress {
  bookPage: number | null
  bookPages: number | null
  chapterPage: number | null
  /** Total pages in the current chapter — the conversion factor between a
   *  chapter-relative fraction and the book-level pace. Null when foliate has
   *  not reported section boundaries. */
  chapterPages?: number | null
  chapterPagesLeft: number | null
  /** Unrounded progress still ahead. The page figures are whole numbers, so a
   *  book can sit on its last page with text left in it — this is what keeps
   *  "Done" meaning actually finished instead of "no whole page left". */
  fractionRemaining: number | null
  chapterFractionRemaining: number | null
}

export interface ReadingTimeEstimate {
  chapterMinutes: number | null
  bookMinutes: number | null
  chapterPagesLeft: number | null
  bookPagesLeft: number | null
}

export interface ChapterSectionRange {
  start: number
  end: number
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/** Readest's fallback pace is roughly one minute per book page. Keep this
 * deliberately conservative and explicit: it is an estimate until zreader
 * has enough per-book reading history to learn a personal pace. */
export const DEFAULT_MINUTES_PER_PAGE = 1

export function getReadingTimeEstimate(
  progress: ReadingProgress,
  minutesPerPage = DEFAULT_MINUTES_PER_PAGE,
  minutesPerBook: number | null = null,
): ReadingTimeEstimate {
  const pace = Number.isFinite(minutesPerPage) && minutesPerPage > 0
    ? minutesPerPage
    : DEFAULT_MINUTES_PER_PAGE
  const bookPace = typeof minutesPerBook === 'number'
    && Number.isFinite(minutesPerBook) && minutesPerBook > 0
    ? minutesPerBook
    : null
  const bookPagesLeft = progress.bookPage != null && progress.bookPages != null
    ? Math.max(0, progress.bookPages - progress.bookPage)
    : null
  const chapterPagesLeft = progress.chapterPagesLeft
  const bookPages = progress.bookPages
  // Whole pages drive the default minutes so "14 pages left" and "14 min
  // left" agree; the unrounded remainder only decides the "Done" boundary,
  // because sitting on the last whole page still means text is left to read.
  const pageMinutes = (pagesLeft: number | null, fractionRemaining: number | null): number | null => {
    if (pagesLeft == null) return null
    if (pagesLeft <= 0) return fractionRemaining != null && fractionRemaining > 0 ? 1 : 0
    return Math.max(1, Math.round(pagesLeft * pace))
  }
  // A measured personal pace is known as a whole-book duration, so use the
  // unrounded fraction directly. Page rounding would quantise the estimate to
  // the current layout's page size (a coarse 34-page book moved in ~50-minute
  // jumps); this stays smooth and survives font/layout changes.
  const fractionMinutes = (fractionRemaining: number | null, pagesLeft: number | null): number | null => {
    if (bookPace == null) return pageMinutes(pagesLeft, fractionRemaining)
    if (fractionRemaining == null) return pageMinutes(pagesLeft, fractionRemaining)
    if (fractionRemaining <= 0) return 0
    return Math.max(1, Math.round(fractionRemaining * bookPace))
  }
  // A chapter fraction is relative to the CHAPTER, not the book, so multiplying
  // it by the whole-book duration billed a 6-page remainder as hours. Convert
  // through the chapter's share of the book instead: derive a per-page rate from
  // the book pace and apply it to the chapter's pages. perPage = bookPace / bookPages;
  // chapter = chapterFractionRemaining * chapterPages * perPage.
  const chapterFractionMinutes = (
    fractionRemaining: number | null,
    pagesLeft: number | null,
    chapterTotal: number | null | undefined,
  ): number | null => {
    // no measured book pace, or no chapter/page geometry to weight it by —
    // the page-based path is the honest answer
    if (bookPace == null) return pageMinutes(pagesLeft, fractionRemaining)
    if (fractionRemaining == null) return pageMinutes(pagesLeft, fractionRemaining)
    if (fractionRemaining <= 0) return 0
    if (chapterTotal == null || bookPages == null) return pageMinutes(pagesLeft, fractionRemaining)
    if (!Number.isFinite(chapterTotal) || chapterTotal < 1) return pageMinutes(pagesLeft, fractionRemaining)
    if (!Number.isFinite(bookPages) || bookPages < 1) return pageMinutes(pagesLeft, fractionRemaining)
    return Math.max(1, Math.round(fractionRemaining * chapterTotal * (bookPace / bookPages)))
  }
  const bookMinutes = fractionMinutes(progress.fractionRemaining, bookPagesLeft)
  const rawChapterMinutes = chapterFractionMinutes(
    progress.chapterFractionRemaining,
    chapterPagesLeft,
    progress.chapterPages,
  )
  // Structural invariant: a chapter can never take longer than the whole book.
  // This is what stops the whole class of bug that preceded it — a chapter
  // estimate scaling off a book-level quantum.
  const chapterMinutes = rawChapterMinutes != null && bookMinutes != null
    ? Math.min(rawChapterMinutes, bookMinutes)
    : rawChapterMinutes
  return {
    chapterMinutes,
    bookMinutes,
    chapterPagesLeft,
    bookPagesLeft,
  }
}

export function formatReadingTime(minutes: number | null): string {
  if (minutes == null) return '—'
  if (minutes <= 0) return 'Done'
  const rounded = Math.max(1, Math.round(minutes))
  const hours = Math.floor(rounded / 60)
  const rest = rounded % 60
  return hours > 0 ? `${hours}h ${String(rest).padStart(2, '0')}m` : `${rounded} min`
}

/** Derives the page figures shown by the reader's progress panel. Fractions
 * are book-relative section boundaries, as reported by foliate. */
export function getReadingProgress(
  fraction: number,
  pageTotal: number,
  sectionIndex: number | null,
  sectionFractions: number[],
  chapterRange?: ChapterSectionRange | null,
): ReadingProgress {
  if (!Number.isFinite(fraction) || !Number.isFinite(pageTotal) || pageTotal < 1) {
    return {
      bookPage: null, bookPages: null, chapterPage: null, chapterPages: null, chapterPagesLeft: null,
      fractionRemaining: null, chapterFractionRemaining: null,
    }
  }

  const bookPages = Math.max(1, Math.round(pageTotal))
  const bookPage = clamp(Math.floor(clamp(fraction, 0, 1) * bookPages) + 1, 1, bookPages)
  const fractionRemaining = 1 - clamp(fraction, 0, 1)
  const withoutChapter = {
    bookPage, bookPages, chapterPage: null, chapterPages: null, chapterPagesLeft: null,
    fractionRemaining, chapterFractionRemaining: null,
  }
  if (sectionIndex == null || sectionIndex < 0) return withoutChapter

  const startIndex = chapterRange?.start ?? sectionIndex
  const endIndex = chapterRange?.end ?? sectionIndex + 1
  const start = sectionFractions[startIndex]
  if (start == null) return withoutChapter

  // The final section (and the final TOC chapter) has no following section to
  // take its end boundary from — the end of the book is that boundary. Without
  // this, the chapter page/ETA figures disappeared in the last chapter of every
  // book, which is exactly where a reader looks for them.
  const end = sectionFractions[endIndex] ?? 1
  if (end <= start) return withoutChapter

  const chapterPages = Math.max(1, Math.round((end - start) * bookPages))
  const chapterProgress = clamp((fraction - start) / (end - start), 0, 1)
  const chapterPage = clamp(Math.floor(chapterProgress * chapterPages + 1e-9) + 1, 1, chapterPages)
  return {
    bookPage,
    bookPages,
    chapterPage,
    chapterPages,
    chapterPagesLeft: Math.max(0, chapterPages - chapterPage),
    fractionRemaining,
    chapterFractionRemaining: 1 - chapterProgress,
  }
}
