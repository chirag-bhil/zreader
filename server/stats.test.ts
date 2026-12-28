import { describe, expect, it } from 'vitest'
import { dayKeyAtOffset, streakLength, summarizeReadingLog } from './stats.ts'

describe('reading stats calendar boundaries', () => {
  it('uses the reader timezone rather than the server timezone for a heartbeat day', () => {
    expect(dayKeyAtOffset(new Date('2026-10-18T23:30:00.000Z'), -330)).toBe('2026-10-19')
    expect(dayKeyAtOffset(new Date('2026-10-18T23:30:00.000Z'), 330)).toBe('2026-10-18')
  })

  it('continues a streak from yesterday when today has not reached one minute', () => {
    expect(streakLength(new Set(['2026-10-16', '2026-10-17']), '2026-10-18')).toBe(2)
    expect(streakLength(new Set(['2026-10-17']), '2026-10-18')).toBe(1)
  })
})

describe('reading stats summary', () => {
  const today = '2026-10-29'
  const log = [
    { book_id: 'a', day: '2026-10-29', seconds: 1800 },
    { book_id: 'b', day: '2026-10-29', seconds: 1200 },
    { book_id: 'a', day: '2026-10-28', seconds: 600 },
    { book_id: 'a', day: '2026-09-15', seconds: 7200 },
    { book_id: 'ghost', day: '2026-10-27', seconds: 30 },
  ]

  it('totals today across books and attributes a day to each book', () => {
    const summary = summarizeReadingLog(log, today)
    expect(summary.totalSeconds).toBe(10_830)
    expect(summary.todaySeconds).toBe(3000)
    const todayEntry = summary.last30.at(-1)!
    expect(todayEntry).toMatchObject({ day: today, seconds: 3000 })
    expect(todayEntry.books).toEqual([
      { bookId: 'a', seconds: 1800 },
      { bookId: 'b', seconds: 1200 },
    ])
  })

  it('fills empty days and keeps the 30-day window bounded', () => {
    const summary = summarizeReadingLog(log, today)
    expect(summary.last30).toHaveLength(30)
    expect(summary.last30[0]!.day).toBe('2026-09-30')
    // the September reading is outside the chart but still in the totals
    expect(summary.last30.some(d => d.day === '2026-09-15')).toBe(false)
    expect(summary.last30.find(d => d.day === '2026-10-26')!.seconds).toBe(0)
  })

  it('counts a day as active from its total, not one book row', () => {
    // 30s + 30s on the same day is a minute of reading even though neither
    // row reaches the threshold alone
    const summary = summarizeReadingLog([
      { book_id: 'a', day: today, seconds: 30 },
      { book_id: 'b', day: today, seconds: 30 },
    ], today)
    expect(summary.activeDays).toBe(1)
    expect(summary.activeDaySet.has(today)).toBe(true)
  })

  it('reports the best day and sorts books by time', () => {
    const summary = summarizeReadingLog(log, today)
    expect(summary.bestDay).toEqual({ day: '2026-09-15', seconds: 7200 })
    expect(summary.perBook[0]).toEqual({ bookId: 'a', seconds: 9600 })
  })

  it('ignores malformed or non-positive rows rather than throwing', () => {
    const summary = summarizeReadingLog([
      { book_id: 'a', day: 'not-a-day', seconds: 600 },
      { book_id: 'a', day: today, seconds: Number.NaN },
      { book_id: 'a', day: today, seconds: -20 },
    ], today)
    expect(summary.totalSeconds).toBe(0)
    expect(summary.last30.at(-1)!.seconds).toBe(0)
  })
})
