import type { Book } from '../types'

export type ShelfFilter = 'all' | 'recent' | 'reading' | 'paused' | 'completed' | 'unread' | 'favorites'

/** Where an explicit status ends and progress-derived guessing begins. */
export const COMPLETED_FRACTION = 0.99

/** Fractions below this are float dust, not reading: a never-opened book has
 *  been observed carrying 2.220446049250313e-16 (Number.EPSILON) instead of
 *  0, and strict `=== 0` silently moved it off the Unread shelf. A thousandth
 *  of a book is under half a page of a 500-page volume — nobody has read it. */
export const STARTED_FRACTION = 0.001

/** The single rule for which shelf a book belongs on. An explicit status
 *  ALWAYS wins — it is the reader's own choice — and only a book with no
 *  status is placed by how far it has been read.
 *
 *  Deliberately the only implementation: the shelf filter and the "N unread"
 *  header count used to carry separate versions of this logic, so an explicit
 *  "unread" on a book with progress put it on the Unread shelf while the
 *  count said otherwise. */
export function bookShelfMatch(book: Book, shelf: ShelfFilter): boolean {
  const fraction = book.progress_fraction
  switch (shelf) {
    case 'all':
    case 'recent':
      return true
    case 'favorites':
      return book.favorite
    case 'reading':
      return book.status === 'reading'
        || (book.status == null && fraction != null && fraction >= STARTED_FRACTION && fraction < COMPLETED_FRACTION)
    case 'paused':
      return book.status === 'paused'
    case 'completed':
      return book.status === 'completed'
        || (book.status == null && fraction != null && fraction >= COMPLETED_FRACTION)
    case 'unread':
      return book.status === 'unread'
        || (book.status == null && (fraction == null || fraction < STARTED_FRACTION))
  }
}

/** the count in the library header must agree with the Unread shelf */
export const isUnreadBook = (book: Book): boolean => bookShelfMatch(book, 'unread')
