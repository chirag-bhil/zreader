/* Reading-pace estimate: how long this reader actually takes to finish a
   book, derived from the seconds already logged in reading_log against the
   progress those seconds bought. Deliberately fraction-based rather than
   page-based: a "page" changes with font size, layout and device, the
   book-relative progress fraction does not. */

/** enough history to extrapolate a whole book from one book's own pace */
export const MIN_BOOK_SECONDS = 10 * 60
/** enough history to extrapolate from the library-wide pace */
export const MIN_GLOBAL_SECONDS = 30 * 60
/** don't read a pace out of a few pages' worth of progress */
export const MIN_BOOK_FRACTION = 0.02
/** an estimate beyond this is data noise, not a reading pace — show nothing
 *  rather than a number nobody would believe */
export const MAX_PACE_SECONDS = 100 * 60 * 60

/** Reading time and the amount of *forward* progress it bought, measured
 *  while the reader reads. Unlike `seconds / currentFraction`, this stays
 *  correct for a book that was already half-read when logging started, and it
 *  ignores time spent flipping back through pages the reader had already
 *  passed. */
export interface MeasuredPace {
  seconds: number
  /** fraction of the book advanced by those seconds (0..1) */
  fraction: number
}

/** Total logged seconds per book — used by the stats surfaces, which report
 *  time spent with a book (a real number), NOT by pace estimation: those
 *  seconds include menus, notes and highlights, and dividing them by
 *  progress produced the "this book takes 34 hours" figures. */
export function totalSecondsByBook(
  rows: { book_id: string; seconds: number }[],
): Map<string, number> {
  const totals = new Map<string, number>()
  for (const row of rows) {
    const seconds = Number(row.seconds)
    if (!Number.isFinite(seconds) || seconds <= 0) continue
    totals.set(row.book_id, (totals.get(row.book_id) ?? 0) + seconds)
  }
  return totals
}

/** seconds to read the whole book at the pace shown so far — null while there
 *  is too little history to extrapolate honestly */
export function paceSeconds(seconds: number, fraction: number | null | undefined): number | null {
  if (fraction == null || !Number.isFinite(fraction) || !Number.isFinite(seconds)) return null
  if (seconds < MIN_BOOK_SECONDS || fraction < MIN_BOOK_FRACTION) return null
  const pace = seconds / fraction
  if (!Number.isFinite(pace)) return null
  return pace <= MAX_PACE_SECONDS ? pace : null
}

/** The book's own measured pace first; then the library's measured pace.
 *  A newly started book inherits a real pace from how this reader reads
 *  instead of the flat one-minute-a-page default.
 *
 *  The old third tier — reading_log seconds over current progress — is
 *  gone on purpose: those seconds were logged under the flat accounting
 *  that counted every visible minute as reading, so for any annotated or
 *  long-parked book the quotient was wildly too long (the exact bug this
 *  file exists to fix). An unmeasured book now shows the flat default
 *  until a few minutes of real reading measure it honestly. */
export function readingPaceFor(
  bookId: string,
  measuredByBook?: Map<string, MeasuredPace> | null,
): number | null {
  const measuredOwn = measuredByBook?.get(bookId)
  const own = measuredOwn
    ? paceSeconds(measuredOwn.seconds, measuredOwn.fraction)
    : null
  if (own != null) return own

  // Library-wide measured pace: sum the seconds and the progress those
  // seconds actually bought, so partially-read books don't distort it.
  let measuredSeconds = 0
  let measuredFraction = 0
  for (const sample of measuredByBook?.values() ?? []) {
    if (!Number.isFinite(sample.seconds) || sample.seconds < MIN_BOOK_SECONDS) continue
    if (!Number.isFinite(sample.fraction) || sample.fraction < MIN_BOOK_FRACTION) continue
    measuredSeconds += sample.seconds
    measuredFraction += sample.fraction
  }
  if (measuredSeconds >= MIN_GLOBAL_SECONDS) {
    const library = paceSeconds(measuredSeconds, measuredFraction)
    if (library != null) return library
  }
  return null
}
