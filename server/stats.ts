import { Router } from 'express'
import { getDb } from './db.ts'
import { readingPaceFor } from './readingPace.ts'

/* Reading stats + streaks. The client sends a heartbeat while reading
   (every 30s of visible reading time); the server accumulates per-book,
   per-day seconds in reading_log. Streaks count days with >= 60s. */

const READING_DAY_MIN_SECONDS = 60

const dayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const utcDayKey = (d: Date): string =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`

export const dayKeyAtOffset = (d: Date, timezoneOffsetMinutes: number | null): string => {
  if (timezoneOffsetMinutes == null) return dayKey(d)
  return utcDayKey(new Date(d.getTime() - timezoneOffsetMinutes * 60_000))
}

const validDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && utcDayKey(parsed) === value
}

export function streakLength(days: Set<string>, today: string): number {
  const cursor = new Date(`${today}T00:00:00Z`)
  if (!days.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1)
  let streak = 0
  while (days.has(utcDayKey(cursor))) {
    streak++
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }
  return streak
}

function bestStreak(days: Set<string>): number {
  const sorted = [...days].sort()
  let best = 0
  let run = 0
  let prev: Date | null = null
  for (const d of sorted) {
    const cur = new Date(d + 'T00:00:00Z')
    if (prev && cur.getTime() - prev.getTime() === 86_400_000) run++
    else run = 1
    prev = cur
    best = Math.max(best, run)
  }
  return best
}

export interface ReadingLogRow {
  book_id: string
  day: string
  seconds: number
}

export interface ReadingDay {
  day: string
  seconds: number
  /** that day's reading per book, largest first — the stats dialog shows it
   *  when the reader taps a bar */
  books: { bookId: string; seconds: number }[]
}

export interface ReadingSummary {
  totalSeconds: number
  todaySeconds: number
  activeDays: number
  bestDay: { day: string; seconds: number } | null
  last30: ReadingDay[]
  perBook: { bookId: string; seconds: number }[]
  /** days that reached the active-day threshold, for streaks */
  activeDaySet: Set<string>
}

/** Pure summary of reading_log, used by GET /stats and covered by unit tests.
 *  A day counts as active from its TOTAL across books, not from one book's
 *  row: 40 seconds of two different books is a minute of reading. */
export function summarizeReadingLog(
  log: ReadingLogRow[],
  today: string,
  dayCount = 30,
): ReadingSummary {
  const byDay = new Map<string, { seconds: number; books: Map<string, number> }>()
  const perBook = new Map<string, number>()
  let totalSeconds = 0
  let todaySeconds = 0

  for (const row of log) {
    const seconds = Number(row.seconds)
    if (!Number.isFinite(seconds) || seconds <= 0) continue
    if (typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)) continue
    totalSeconds += seconds
    perBook.set(row.book_id, (perBook.get(row.book_id) ?? 0) + seconds)
    if (row.day === today) todaySeconds += seconds
    const entry = byDay.get(row.day) ?? { seconds: 0, books: new Map<string, number>() }
    entry.seconds += seconds
    entry.books.set(row.book_id, (entry.books.get(row.book_id) ?? 0) + seconds)
    byDay.set(row.day, entry)
  }

  const activeDaySet = new Set<string>()
  let bestDay: { day: string; seconds: number } | null = null
  for (const [day, entry] of byDay) {
    if (entry.seconds >= READING_DAY_MIN_SECONDS) activeDaySet.add(day)
    if (!bestDay || entry.seconds > bestDay.seconds
      || (entry.seconds === bestDay.seconds && day > bestDay.day)) {
      bestDay = { day, seconds: entry.seconds }
    }
  }

  const last30: ReadingDay[] = []
  const cursor = new Date(`${today}T00:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() - (dayCount - 1))
  for (let i = 0; i < dayCount; i++) {
    const key = utcDayKey(cursor)
    const entry = byDay.get(key)
    last30.push({
      day: key,
      seconds: entry?.seconds ?? 0,
      books: entry
        ? [...entry.books.entries()]
          .map(([bookId, seconds]) => ({ bookId, seconds }))
          .sort((a, b) => b.seconds - a.seconds)
        : [],
    })
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  return {
    totalSeconds,
    todaySeconds,
    activeDays: activeDaySet.size,
    bestDay,
    last30,
    perBook: [...perBook.entries()]
      .map(([bookId, seconds]) => ({ bookId, seconds }))
      .sort((a, b) => b.seconds - a.seconds),
    activeDaySet,
  }
}

/** Largest progress a heartbeat can plausibly have read rather than jumped.
 *  Eight pages a minute is already a very fast skim; anything beyond that is
 *  a TOC/search/slider jump and must not become the measured reading pace. */
export function maxPaceAdvance(seconds: number, pageTotal: number | null): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  const pages = (seconds / 60) * 8
  if (pageTotal == null || !Number.isFinite(pageTotal) || pageTotal <= 0) return 0.05
  return Math.min(0.25, pages / pageTotal)
}

function measuredPaces() {
  return new Map(getDb().getReadingPaces().map(row => [row.book_id, {
    seconds: Number(row.seconds) || 0,
    fraction: Number(row.fraction) || 0,
  }]))
}

export function statsRouter() {
  const router = Router()

  router.post('/stats/heartbeat', (req, res) => {
    const bookId = String(req.body?.bookId ?? '')
    // NaN (e.g. seconds: "abc") would make node:sqlite throw a 500
    const raw = Number(req.body?.seconds ?? 0)
    if (!Number.isFinite(raw)) return res.status(400).json({ error: 'invalid seconds' })
    const seconds = Math.max(1, Math.min(3600, raw))
    if (!bookId || !getDb().getBook(bookId)) {
      return res.status(400).json({ error: 'unknown book' })
    }
    const day = validDay(req.body?.day) ? req.body.day : dayKey(new Date())
    const rounded = Math.round(seconds)
    getDb().logReading(bookId, day, rounded)
    const rawFraction = Number(req.body?.fraction)
    const fraction = req.body?.fraction != null && Number.isFinite(rawFraction)
      ? Math.max(0, Math.min(1, rawFraction))
      : null
    const rawPages = Number(req.body?.pageTotal)
    const pageTotal = Number.isFinite(rawPages) && rawPages > 0 ? rawPages : null
    if (fraction != null) {
      getDb().recordReadingPace(bookId, rounded, fraction, maxPaceAdvance(rounded, pageTotal))
    }

    // return the freshly measured pace so an open reader can refine its
    // time-left estimate as it reads instead of waiting for the next open
    res.json({
      ok: true,
      secondsPerBook: readingPaceFor(bookId, measuredPaces()),
    })
  })

  // the reader says the measured time-left is not trustworthy (pre-fix
  // sessions could poison it) — start the measurement over from where the
  // book sits now; the pace stays unmeasured until fresh history accumulates
  router.post('/books/:id/pace-reset', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    getDb().resetBookPace(row.id, row.progress_fraction)
    res.json({ ok: true, secondsPerBook: null })
  })

  router.get('/stats', (req, res) => {
    const rawOffset = Number(req.query.tzOffsetMinutes)
    const timezoneOffsetMinutes = Number.isFinite(rawOffset) && Math.abs(rawOffset) <= 840 ? Math.round(rawOffset) : null
    const today = dayKeyAtOffset(new Date(), timezoneOffsetMinutes)
    const summary = summarizeReadingLog(getDb().getReadingLog(), today)
    res.json({
      totalSeconds: summary.totalSeconds,
      todaySeconds: summary.todaySeconds,
      streakDays: streakLength(summary.activeDaySet, today),
      bestStreak: bestStreak(summary.activeDaySet),
      activeDays: summary.activeDays,
      last7: summary.last30.slice(-7).map(d => ({ day: d.day, seconds: d.seconds })),
      last30: summary.last30,
      bestDay: summary.bestDay,
      perBook: summary.perBook,
    })
  })

  return router
}
