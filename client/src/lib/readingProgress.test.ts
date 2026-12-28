import { describe, expect, it } from 'vitest'
import { formatReadingTime, getReadingProgress, getReadingTimeEstimate } from './readingProgress'
import type { ReadingProgress } from './readingProgress'

describe('reading progress figures', () => {
  it('calculates book and current-chapter pages from section fractions', () => {
    const progress = getReadingProgress(0.35, 100, 1, [0, 0.2, 0.5, 1])
    expect(progress).toMatchObject({
      bookPage: 36,
      bookPages: 100,
      chapterPage: 16,
      chapterPages: 30,
      chapterPagesLeft: 14,
    })
    // derived from divisions, so compare with a tolerance rather than exactly
    expect(progress.fractionRemaining).toBeCloseTo(0.65)
    expect(progress.chapterFractionRemaining).toBeCloseTo(0.5)
  })

  it('returns book pages while chapter boundaries are unavailable', () => {
    expect(getReadingProgress(0.4, 50, 0, [])).toMatchObject({
      bookPage: 21,
      bookPages: 50,
      chapterPage: null,
      chapterPagesLeft: null,
    })
  })

  it('uses TOC chapter boundaries when a chapter spans multiple sections', () => {
    expect(getReadingProgress(0.35, 100, 2, [0, 0.1, 0.2, 0.5, 1], { start: 1, end: 3 })).toMatchObject({
      chapterPage: 26,
      chapterPages: 40,
      chapterPagesLeft: 14,
    })
  })

  it('estimates both chapter and whole-book time from remaining pages', () => {
    const progress = getReadingProgress(0.35, 100, 1, [0, 0.2, 0.5, 1])
    expect(getReadingTimeEstimate(progress)).toMatchObject({
      chapterMinutes: 14,
      bookMinutes: 64,
      chapterPagesLeft: 14,
      bookPagesLeft: 64,
    })
  })

  it('keeps minutes in step with the pages it reports', () => {
    // the panel shows "N pages left" beside "N min left" — at the default
    // one-minute pace those two numbers must not drift apart
    const progress = getReadingProgress(0.35, 100, 1, [0, 0.2, 0.5, 1], { start: 0, end: 3 })
    const time = getReadingTimeEstimate(progress)
    expect(time.chapterMinutes).toBe(time.chapterPagesLeft)
    expect(time.bookMinutes).toBe(time.bookPagesLeft)
  })

  it('uses a measured whole-book pace from the unrounded fraction', () => {
    const progress = getReadingProgress(0.35, 100, 1, [0, 0.2, 0.5, 1])
    // 120 min for the whole book: 65% left → 78 min. The chapter is 30 of the
    // 100 pages and half of it is left, so it costs half of its share of the
    // book: 0.5 * 30 pages * (120/100) min/page = 18 min. (This used to read 60 —
    // the chapter fraction was being multiplied by the whole-book duration.)
    expect(getReadingTimeEstimate(progress, 1, 120)).toMatchObject({
      chapterMinutes: 18,
      bookMinutes: 78,
    })
    // the page-based default would have rounded through whole pages (64/14)
    expect(getReadingTimeEstimate(progress)).toMatchObject({
      chapterMinutes: 14,
      bookMinutes: 64,
    })
  })

  it('keeps the measured estimate honest at the edges', () => {
    const almostDone = getReadingProgress(0.995, 100, 0, [0, 1])
    expect(getReadingTimeEstimate(almostDone, 1, 120).bookMinutes).toBe(1)
    const done = getReadingProgress(1, 100, 0, [0, 1])
    expect(getReadingTimeEstimate(done, 1, 120)).toMatchObject({
      bookMinutes: 0,
      chapterMinutes: 0,
    })
    // an unusable pace falls back to the page default instead of showing 0
    const progress = getReadingProgress(0.5, 100, 0, [0, 1])
    expect(getReadingTimeEstimate(progress, 1, Number.NaN).bookMinutes).toBe(49)
    expect(getReadingTimeEstimate(progress, 1, 0).bookMinutes).toBe(49)
  })

  it('formats estimates compactly for the progress cards', () => {
    expect(formatReadingTime(14)).toBe('14 min')
    expect(formatReadingTime(64)).toBe('1h 04m')
    expect(formatReadingTime(0)).toBe('Done')
    expect(formatReadingTime(null)).toBe('—')
  })

  it('keeps chapter figures in the final section by ending it at the book end', () => {
    const progress = getReadingProgress(0.9, 100, 3, [0, 0.3, 0.6, 0.9])
    expect(progress).toMatchObject({
      bookPage: 91,
      bookPages: 100,
      chapterPage: 1,
      chapterPages: 10,
      chapterPagesLeft: 9,
    })
    expect(progress.fractionRemaining).toBeCloseTo(0.1)
    expect(progress.chapterFractionRemaining).toBeCloseTo(1)
  })

  it('treats a single-section book as one whole-book chapter', () => {
    const progress = getReadingProgress(0.5, 100, 0, [0])
    expect(progress).toMatchObject({
      bookPage: 51,
      bookPages: 100,
      chapterPage: 51,
      chapterPages: 100,
      chapterPagesLeft: 49,
    })
    expect(progress.fractionRemaining).toBeCloseTo(0.5)
    expect(progress.chapterFractionRemaining).toBeCloseTo(0.5)
  })

  it('keeps chapter figures in the final TOC chapter', () => {
    const progress = getReadingProgress(0.8, 100, 3, [0, 0.3, 0.6, 0.8], { start: 3, end: 4 })
    expect(progress).toMatchObject({
      bookPage: 81,
      bookPages: 100,
      chapterPage: 1,
      chapterPages: 20,
      chapterPagesLeft: 19,
    })
    expect(progress.fractionRemaining).toBeCloseTo(0.2)
    expect(progress.chapterFractionRemaining).toBeCloseTo(1)
  })

  it('returns no figures when the page total is unusable', () => {
    const none = {
      bookPage: null, bookPages: null, chapterPage: null, chapterPages: null, chapterPagesLeft: null,
      fractionRemaining: null, chapterFractionRemaining: null,
    }
    expect(getReadingProgress(0.5, 0, 0, [0, 1])).toEqual(none)
    expect(getReadingProgress(0.5, Number.NaN, 0, [0, 1])).toEqual(none)
    expect(getReadingProgress(Number.NaN, 100, 0, [0, 1])).toEqual(none)
  })

  it('falls back to book-only figures for a zero-length section', () => {
    expect(getReadingProgress(0.5, 100, 0, [0.5, 0.5])).toMatchObject({
      bookPage: 51,
      bookPages: 100,
      chapterPage: null,
      chapterPages: null,
      chapterPagesLeft: null,
    })
  })

  it('clamps an out-of-range fraction instead of overflowing the page figures', () => {
    expect(getReadingProgress(1.4, 10, 0, [0, 1])).toMatchObject({
      bookPage: 10,
      bookPages: 10,
      chapterPage: 10,
      chapterPages: 10,
      chapterPagesLeft: 0,
    })
    expect(getReadingProgress(1.4, 10, 0, [0, 1]).fractionRemaining).toBe(0)
    expect(getReadingProgress(-0.5, 10, 0, [0, 1])).toMatchObject({
      bookPage: 1,
      bookPages: 10,
      chapterPage: 1,
      chapterPages: 10,
      chapterPagesLeft: 9,
    })
    expect(getReadingProgress(-0.5, 10, 0, [0, 1]).fractionRemaining).toBe(1)
  })

  it('falls back to the default pace when a pace is unusable', () => {
    const progress = getReadingProgress(0.35, 100, 1, [0, 0.2, 0.5, 1])
    for (const pace of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(getReadingTimeEstimate(progress, pace)).toMatchObject({
        chapterMinutes: 14,
        bookMinutes: 64,
      })
    }
  })

  it('says Done only when the book is actually finished', () => {
    // A coarse page grid put the reader on the last of 34 pages at 97% read
    // (The Girl With the Dragon Tattoo): a whole-page test alone called that
    // "Done book" with 3% of the text still ahead.
    const coarse = getReadingProgress(0.971, 34, 40, [0.97], null)
    expect(coarse.bookPage).toBe(34)
    expect(coarse.fractionRemaining).toBeGreaterThan(0)
    expect(getReadingTimeEstimate(coarse).bookMinutes).toBe(1)

    // on the last whole page of a chapter, with text still left on it
    const chapterLastPage = getReadingProgress(0.995, 100, 0, [0, 1])
    expect(chapterLastPage.chapterPagesLeft).toBe(0)
    expect(getReadingTimeEstimate(chapterLastPage, 1).chapterMinutes).toBe(1)

    // genuinely at the end: no pages and no progress left
    const finished = getReadingProgress(1, 34, 0, [0, 1])
    expect(getReadingTimeEstimate(finished).bookMinutes).toBe(0)
    expect(getReadingTimeEstimate(finished).chapterMinutes).toBe(0)
    expect(formatReadingTime(0)).toBe('Done')
  })

  it('gives a chapter its own share of the book pace, not the whole book', () => {
    // Cuckoo's Egg, 21 Nov 2026, straight from the Progress panel:
    //   CHAPTER LEFT 8h 25m / 6 pages      BOOK LEFT 13h 01m / 562 pages
    // 576 pages, book pace 781 min (13h 01m), a 10-page chapter with 6/10 left.
    // fractionRemaining is the panel's 562/576 — that is what produces 13h 01m.
    const live = {
      bookPage: 14, bookPages: 576, chapterPage: 5, chapterPages: 10, chapterPagesLeft: 6,
      fractionRemaining: 562 / 576, chapterFractionRemaining: 0.6,
    } satisfies ReadingProgress
    const time = getReadingTimeEstimate(live, 781 / 576, 781)
    // book: round(562/576 * 781) = round(762.09) = 762 min — 12h 42m; the panel's
    // 13h 01m is 781 min, the un-rounded book total, shown at fraction 1.
    // chapter: 0.6 * 10 pages * (781/576) ≈ 8 min. It used to be
    // round(0.6 * 781) = 469 min = 7h 49m, the 61x error.
    expect(time.chapterMinutes).toBe(8)
    expect(time.bookMinutes).toBe(762)
    expect(formatReadingTime(time.chapterMinutes)).toBe('8 min')
    expect(formatReadingTime(time.bookMinutes)).toBe('12h 42m')

    // with the whole book still ahead, the book figure IS the panel's 13h 01m,
    // and the chapter figure stays ~8 min rather than 8h 25m
    const panel = { ...live, fractionRemaining: 1 }
    const panelTime = getReadingTimeEstimate(panel, 781 / 576, 781)
    expect(panelTime.bookMinutes).toBe(781)
    expect(formatReadingTime(panelTime.bookMinutes)).toBe('13h 01m')
    expect(panelTime.chapterMinutes).toBe(8)
    expect(formatReadingTime(panelTime.chapterMinutes)).toBe('8 min')
  })

  it('never estimates a chapter longer than the whole book', () => {
    // deliberately absurd: a chapter claiming to be longer than its book
    const absurd = {
      bookPage: 1, bookPages: 10, chapterPage: 1, chapterPages: 5000, chapterPagesLeft: 4999,
      fractionRemaining: 1, chapterFractionRemaining: 1,
    } satisfies ReadingProgress
    const time = getReadingTimeEstimate(absurd, 1, 600)
    expect(time.bookMinutes).toBe(600)
    expect(time.chapterMinutes).toBeLessThanOrEqual(time.bookMinutes as number)
    expect(time.chapterMinutes).toBe(600)
    // and the same guard on a realistic book: chapter never overruns the book
    const realistic = getReadingProgress(0.1, 300, 1, [0, 0.1, 0.6, 1])
    const realisticTime = getReadingTimeEstimate(realistic, 1, 400)
    expect(realisticTime.chapterMinutes).toBeLessThanOrEqual(realisticTime.bookMinutes as number)
  })

  it('falls back to the page pace when the chapter geometry is missing', () => {
    const noChapterPages = {
      bookPage: 20, bookPages: 100, chapterPage: 3, chapterPages: null, chapterPagesLeft: 7,
      fractionRemaining: 0.8, chapterFractionRemaining: 0.7,
    } satisfies ReadingProgress
    expect(getReadingTimeEstimate(noChapterPages, 1, 120).chapterMinutes).toBe(7)
    const noBookPages = {
      bookPage: 20, bookPages: null, chapterPage: 3, chapterPages: 10, chapterPagesLeft: 7,
      fractionRemaining: 0.8, chapterFractionRemaining: 0.7,
    } satisfies ReadingProgress
    const fallback = getReadingTimeEstimate(noBookPages, 1, 120)
    expect(fallback.chapterMinutes).toBe(7)
    expect(Number.isFinite(fallback.chapterMinutes as number)).toBe(true)
    expect(Number.isNaN(fallback.chapterMinutes as number)).toBe(false)
    // zero-length / unusable geometry must not divide by zero into Infinity
    const zeroChapter = {
      bookPage: 20, bookPages: 100, chapterPage: 1, chapterPages: 0, chapterPagesLeft: 5,
      fractionRemaining: 0.8, chapterFractionRemaining: 0.5,
    } satisfies ReadingProgress
    const zeroTime = getReadingTimeEstimate(zeroChapter, 1, 120)
    expect(Number.isFinite(zeroTime.chapterMinutes as number)).toBe(true)
    expect(zeroTime.chapterMinutes).toBe(5)
  })
})
