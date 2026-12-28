import { describe, expect, it } from 'vitest'
import { MIN_BOOK_FRACTION, MIN_BOOK_SECONDS, paceSeconds, readingPaceFor, totalSecondsByBook } from './readingPace.ts'

describe('reading pace from the reading log', () => {
  it('sums logged seconds per book and ignores unusable rows', () => {
    const totals = totalSecondsByBook([
      { book_id: 'a', seconds: 600 },
      { book_id: 'a', seconds: 300 },
      { book_id: 'b', seconds: 900 },
      { book_id: 'c', seconds: 0 },
      { book_id: 'c', seconds: Number.NaN },
    ])
    expect(totals.get('a')).toBe(900)
    expect(totals.get('b')).toBe(900)
    expect(totals.has('c')).toBe(false)
  })

  it('extrapolates a whole-book pace from the seconds progress bought', () => {
    // an hour of reading bought half the book → the whole book is ~2 hours
    expect(paceSeconds(3600, 0.5)).toBe(7200)
  })

  it('refuses to extrapolate from too little history', () => {
    expect(paceSeconds(MIN_BOOK_SECONDS - 1, 0.5)).toBeNull()
    expect(paceSeconds(3600, MIN_BOOK_FRACTION - 0.001)).toBeNull()
    expect(paceSeconds(3600, null)).toBeNull()
    expect(paceSeconds(3600, undefined)).toBeNull()
    expect(paceSeconds(Number.NaN, 0.5)).toBeNull()
    expect(paceSeconds(3600, Number.NaN)).toBeNull()
  })

  it('refuses an implausible pace rather than showing a number nobody believes', () => {
    // 8000s bought only 2% → 111 hours for one book is noise, not a pace
    expect(paceSeconds(8000, MIN_BOOK_FRACTION)).toBeNull()
  })

  it('measures forward progress instead of dividing time by current progress', () => {
    // the book was already 40% read when tracking started; one hour then
    // bought 10%. The old current-progress estimate (3600 / 0.5 = 2h/book)
    // is 5x too short — the measured pace tells the truth: 10h/book.
    const measured = new Map([['midway', { seconds: 3600, fraction: 0.1 }]])
    expect(readingPaceFor('midway', measured)).toBe(36000)
  })

  it('falls back to the library-wide measured pace for a book with no ticks yet', () => {
    const measured = new Map([
      ['a', { seconds: 3600, fraction: 0.25 }],
      ['b', { seconds: 1800, fraction: 0.25 }],
    ])
    // 5400s bought 0.5 of progress across the library → ~3h per book
    expect(readingPaceFor('fresh', measured)).toBe(10800)
  })

  it('does not let a tiny measured sample set the pace', () => {
    const measured = new Map([
      // only five minutes measured on this book — not enough to extrapolate
      ['a', { seconds: 300, fraction: 0.01 }],
      // another book has enough history to provide a library pace
      ['b', { seconds: 3600, fraction: 0.25 }],
    ])
    // the tiny own sample is skipped; the measured library pace (4h/book) is
    // trusted while the book keeps measuring
    expect(readingPaceFor('a', measured)).toBe(14400)
  })

  it('ignores measured rows that contributed almost no progress', () => {
    const measured = new Map([
      ['good', { seconds: 3600, fraction: 0.25 }],
      ['idle', { seconds: 7200, fraction: 0.005 }],
    ])
    // the idle book must not drag the library measurement toward days/book
    expect(readingPaceFor('fresh', measured)).toBe(14400)
  })

  it('never revives the poisoned legacy estimate for existing books', () => {
    // the reported bug: books measured under the old flat accounting (every
    // visible minute counted as reading) showed absurd time-left. Twenty
    // logged hours at 58% once produced "34 hours left" — that path is gone.
    // Unmeasured books show the client's flat default until real reading
    // measures them honestly.
    const measured = new Map()
    expect(readingPaceFor('legacy-book', measured)).toBeNull()
    expect(readingPaceFor('legacy-book')).toBeNull()
  })

  it('prefers the book’s own measured pace over the library-wide one', () => {
    const measured = new Map([
      ['slow', { seconds: 7200, fraction: 0.5 }],
      ['fast', { seconds: 1800, fraction: 0.4 }],
    ])
    expect(readingPaceFor('slow', measured)).toBe(14400)
    expect(readingPaceFor('fast', measured)).toBe(4500)
  })

  it('reports no pace at all while the library has too little measured history', () => {
    const measured = new Map([['a', { seconds: 300, fraction: 0.5 }]])
    expect(readingPaceFor('fresh', measured)).toBeNull()
    expect(readingPaceFor('missing')).toBeNull()
  })
})
