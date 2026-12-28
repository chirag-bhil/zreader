import type { Book } from '../types'

/** The sectioning behind the enhanced library home: a continue-reading hero
 *  plus shelf rows, partitioned so a book shows in exactly one place until
 *  the series shelves (which deliberately overlap the tail sections — a
 *  finished book belongs on its series shelf). Pure so it is unit-testable. */

export interface EnhancedShelf {
  title: string
  books: Book[]
  numbered?: boolean
}

export interface EnhancedSections {
  hero: Book | null
  shelves: EnhancedShelf[]
}

export const isReadingBook = (b: Book): boolean => {
  const f = b.progress_fraction
  return b.status === 'reading' || b.status === 'paused' || (f != null && f > 0.005 && f < 0.995)
}

export const isFinishedBook = (b: Book): boolean =>
  b.status === 'completed' || b.completed_at != null

export function buildEnhancedSections(books: Book[]): EnhancedSections {
  const reading = [...new Map(books.filter(isReadingBook).map(b => [b.id, b])).values()]
    .sort((a, b) => b.updated_at - a.updated_at)
  const hero = reading[0] ?? null
  const readingIds = new Set(reading.map(b => b.id))
  const rest = books.filter(b => !readingIds.has(b.id))

  // series shelves first: any series with 2+ books, series order preserved —
  // a series book's home is its series shelf, so "Recently added" never
  // hides it among uploads
  const seriesMap = new Map<string, Book[]>()
  for (const b of rest) {
    const s = b.series?.trim()
    if (!s) continue
    const list = seriesMap.get(s) ?? []
    list.push(b)
    seriesMap.set(s, list)
  }
  const series = [...seriesMap.entries()]
    .map(([name, bs]) => ({
      name,
      books: [...bs].sort((a, b) => (a.series_index ?? 999) - (b.series_index ?? 999)),
    }))
    .filter(s => s.books.length >= 2)
    .sort((a, b) => a.name.localeCompare(b.name))
  const inSeries = new Set(series.flatMap(s => s.books.map(b => b.id)))

  const notInSeries = rest.filter(b => !inSeries.has(b.id))
  const added = [...notInSeries].sort((a, b) => b.created_at - a.created_at).slice(0, 12)
  const addedIds = new Set(added.map(b => b.id))
  const library = [...notInSeries.filter(b => !addedIds.has(b.id))]
    .sort((a, b) => a.title.localeCompare(b.title))

  const shelves: EnhancedShelf[] = [
    { title: 'Continue reading', books: reading.slice(1) },
    ...series.map(s => ({ title: s.name, books: s.books, numbered: true })),
    { title: 'Recently added', books: added },
    { title: 'The library', books: library },
  ].filter(s => s.books.length > 0)
  return { hero, shelves }
}
