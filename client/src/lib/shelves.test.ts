import { describe, expect, it } from 'vitest'
import type { Book } from '../types'
import { bookShelfMatch, isUnreadBook } from './shelves'

const book = (patch: Partial<Book>): Book => ({
  id: 'b',
  title: 'T',
  author: 'A',
  file_url: '/f',
  cover_url: null,
  size: 0,
  mime: 'application/epub+zip',
  created_at: 0,
  updated_at: 0,
  favorite: false,
  status: null,
  progress_cfi: null,
  progress_fraction: null,
  ...patch,
} as Book)

describe('shelf placement', () => {
  it('places a book with no status by how far it has been read', () => {
    expect(bookShelfMatch(book({ progress_fraction: null }), 'unread')).toBe(true)
    expect(bookShelfMatch(book({ progress_fraction: 0 }), 'unread')).toBe(true)
    expect(bookShelfMatch(book({ progress_fraction: 0.4 }), 'reading')).toBe(true)
    expect(bookShelfMatch(book({ progress_fraction: 0.4 }), 'unread')).toBe(false)
    expect(bookShelfMatch(book({ progress_fraction: 0.99 }), 'completed')).toBe(true)
    expect(bookShelfMatch(book({ progress_fraction: 0.99 }), 'reading')).toBe(false)
  })

  it('lets an explicit status win over progress in both directions', () => {
    // read to the end but the reader says they are still reading it
    const reReading = book({ status: 'reading', progress_fraction: 1 })
    expect(bookShelfMatch(reReading, 'reading')).toBe(true)
    expect(bookShelfMatch(reReading, 'completed')).toBe(false)
    // started, but the reader says it is not started
    const parked = book({ status: 'unread', progress_fraction: 0.3 })
    expect(bookShelfMatch(parked, 'unread')).toBe(true)
    expect(bookShelfMatch(parked, 'reading')).toBe(false)
    const finished = book({ status: 'completed', progress_fraction: 0 })
    expect(bookShelfMatch(finished, 'completed')).toBe(true)
    expect(bookShelfMatch(finished, 'unread')).toBe(false)
    expect(bookShelfMatch(book({ status: 'paused', progress_fraction: 0 }), 'paused')).toBe(true)
  })

  it('keeps the header count and the Unread shelf on the same rule', () => {
    const books = [
      book({ id: 'never-opened' }),
      book({ id: 'started', progress_fraction: 0.3 }),
      book({ id: 'finished', progress_fraction: 1 }),
      book({ id: 'marked-unread', status: 'unread', progress_fraction: 0.3 }),
      book({ id: 'marked-reading', status: 'reading', progress_fraction: 0 }),
      book({ id: 'fav', favorite: true, progress_fraction: 0 }),
    ]
    const count = books.filter(isUnreadBook).length
    const shelf = books.filter(b => bookShelfMatch(b, 'unread')).length
    expect(count).toBe(shelf)
    // 'marked-unread' has progress: the old count rule dropped it while the
    // shelf kept it, which is exactly the disagreement this replaced
    expect(count).toBe(3)
    expect(books.filter(isUnreadBook).map(b => b.id)).toEqual(['never-opened', 'marked-unread', 'fav'])
  })

  it('treats float-dust fractions as unread, not as started', () => {
    // observed in the wild: a never-opened book carried Number.EPSILON
    // instead of 0, and a strict `=== 0` silently moved it off the Unread
    // shelf and out of the header count
    const dust = 2.220446049250313e-16
    expect(bookShelfMatch(book({ progress_fraction: dust }), 'unread')).toBe(true)
    expect(bookShelfMatch(book({ progress_fraction: dust }), 'reading')).toBe(false)
    // anything that is genuinely "less than half a page" reads as unstarted
    expect(bookShelfMatch(book({ progress_fraction: 0.0009 }), 'unread')).toBe(true)
    // but real progress is real
    expect(bookShelfMatch(book({ progress_fraction: 0.001 }), 'unread')).toBe(false)
    expect(bookShelfMatch(book({ progress_fraction: 0.001 }), 'reading')).toBe(true)
  })

  it('treats favorites and the flat shelves as pass-throughs', () => {
    expect(bookShelfMatch(book({ favorite: false }), 'favorites')).toBe(false)
    expect(bookShelfMatch(book({ favorite: true }), 'favorites')).toBe(true)
    expect(bookShelfMatch(book({}), 'all')).toBe(true)
    expect(bookShelfMatch(book({}), 'recent')).toBe(true)
  })
})
