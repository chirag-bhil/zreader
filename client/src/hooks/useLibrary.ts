import { useEffect, useMemo, useState } from 'react'
import type { Book } from '../types'
import { bookShelfMatch, type ShelfFilter } from '../lib/shelves'

export type { ShelfFilter }
export type SortKey = 'opened' | 'added' | 'title' | 'author' | 'progress'
export type LibraryViewMode = 'grid' | 'list'
export type GroupBy = 'none' | 'series' | 'author'

export interface BookGroup {
  id: string
  name: string
  kind: 'series' | 'author'
  books: Book[]
}

export type LibraryItem = Book | BookGroup

const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key)
      return raw == null ? fallback : JSON.parse(raw) as T
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* ignore */
    }
  },
}

const normalize = (s: string) => s.toLowerCase().trim()

export function matchesQuery(book: Book, query: string): boolean {
  const q = normalize(query)
  if (!q) return true
  const haystack = normalize([
    book.title,
    book.author,
    book.series ?? '',
  ].join(' '))
  return q.split(/\s+/).every(token => haystack.includes(token))
}

export const shelfMatch = bookShelfMatch

export function dedupeBooks(books: Book[]): Book[] {
  const seen = new Set<string>()
  const out: Book[] = []
  for (const book of [...books].sort((a, b) => b.created_at - a.created_at)) {
    const key = normalize(book.title)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(book)
  }
  return out
}

export function sortBooks(books: Book[], key: SortKey, desc: boolean): Book[] {
  const dir = desc ? -1 : 1
  const list = [...books]
  switch (key) {
    case 'opened': {
      // last-read first (progress saves bump updated_at); never-opened
      // books trail in "newest added" order so the home page still shows
      // fresh uploads sensibly
      const t = (b: Book) => b.updated_at || 0
      return list.sort((a, b) => dir * (t(a) - t(b)) || b.created_at - a.created_at)
    }
    case 'added':
      return list.sort((a, b) => dir * (a.created_at - b.created_at))
    case 'title':
      return list.sort((a, b) => dir * normalize(a.title).localeCompare(normalize(b.title)))
    case 'author':
      return list.sort((a, b) =>
        dir * (normalize(a.author) || 'zzz').localeCompare(normalize(b.author) || 'zzz'))
    case 'progress': {
      const p = (b: Book) => b.progress_fraction ?? -1
      return list.sort((a, b) => dir * (p(a) - p(b)))
    }
  }
}

// ported from Readest libraryUtils.parseAuthors — "A & B", "A, B", "A and B"
export function parseAuthors(authorString: string): string[] {
  if (!authorString || !authorString.trim()) return []
  return authorString
    .split(/\s*(?:,|&|\band\b)\s*/i)
    .map(a => a.trim())
    .filter(a => a.length > 0)
}

const seriesIndex = (b: Book) => b.series_index ?? Infinity

/**
 * Group already-filtered/sorted books by series or author (Readest
 * createBookGroups port). Books without a series/author stay as individual
 * items; co-authored books appear in every author group. Series groups are
 * ordered by series index ascending; groups themselves are ordered by name.
 */
export function buildGroups(books: Book[], groupBy: GroupBy): LibraryItem[] {
  const map = new Map<string, Book[]>()
  const ungrouped: Book[] = []
  for (const book of books) {
    const keys = groupBy === 'series'
      ? book.series?.trim() ? [book.series.trim()] : []
      : parseAuthors(book.author)
    if (!keys.length) {
      ungrouped.push(book)
      continue
    }
    for (const key of keys) {
      const list = map.get(key)
      if (list) list.push(book)
      else map.set(key, [book])
    }
  }
  const groups: BookGroup[] = Array.from(map.entries()).map(([name, groupBooks]) => ({
    id: `${groupBy}:${name}`,
    name,
    kind: groupBy as BookGroup['kind'],
    books: groupBy === 'series'
      ? [...groupBooks].sort((a, b) => seriesIndex(a) - seriesIndex(b))
      : groupBooks,
  }))
  groups.sort((a, b) => normalize(a.name).localeCompare(normalize(b.name)))
  return [...groups, ...ungrouped]
}

export function useLibrary(books: Book[], collectionId: string | null = null, recents: string[] = []) {
  const [query, setQuery] = useState('')
  // the grid reconciles its whole item list per keystroke — debounce the
  // FILTER value so fast typing rebuilds the visible list once, while the
  // input itself stays live (it writes `query` directly)
  const [debouncedQuery, setDebouncedQuery] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 150)
    return () => clearTimeout(t)
  }, [query])
  const [shelf, setShelf] = useState<ShelfFilter>('all')
  const [sortKey, setSortKey] = useState<SortKey>(() => store.get('zr:sort', 'opened'))
  const [sortDesc, setSortDesc] = useState(() => store.get('zr:sortDesc', true))
  const [viewMode, setViewMode] = useState<LibraryViewMode>(() => store.get('zr:view', 'grid'))
  const [dedupe, setDedupe] = useState(() => store.get('zr:dedupe', false))
  const [groupBy, setGroupByState] = useState<GroupBy>(() => store.get('zr:groupBy', 'none'))
  const [activeGroupName, setActiveGroupName] = useState<string | null>(null)

  useEffect(() => { store.set('zr:view', viewMode) }, [viewMode])
  useEffect(() => { store.set('zr:sort', sortKey) }, [sortKey])
  useEffect(() => { store.set('zr:sortDesc', sortDesc) }, [sortDesc])
  useEffect(() => { store.set('zr:dedupe', dedupe) }, [dedupe])
  useEffect(() => { store.set('zr:groupBy', groupBy) }, [groupBy])

  // grouping is a presentation layer over the visible list — search and the
  // Recent shelf show flat results instead (Readest does the same)
  const groupingActive = groupBy !== 'none' && !debouncedQuery && shelf !== 'recent'

  const setGroupBy = (g: GroupBy) => {
    setGroupByState(g)
    setActiveGroupName(null)
  }

  // leaving the grouped view (search, the Recent shelf, grouping off) drops
  // the drill-down, so clearing the query can't silently re-open a group the
  // reader had already left
  useEffect(() => {
    if (!groupingActive && activeGroupName) setActiveGroupName(null)
  }, [groupingActive, activeGroupName])

  const visible = useMemo(() => {
    let list = books
    if (collectionId) list = list.filter(b => (b.collections ?? []).includes(collectionId))
    if (debouncedQuery) list = list.filter(b => matchesQuery(b, debouncedQuery))
    list = list.filter(b => shelfMatch(b, shelf))
    if (shelf === 'recent') {
      // only actually-recent books, in recency order (the old code fell
      // through to "every book at the end" — indistinguishable from All)
      const order = new Map(recents.map((id, i) => [id, i]))
      return [...list]
        .filter(b => order.has(b.id))
        .sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999))
    }
    if (dedupe) list = dedupeBooks(list)
    return sortBooks(list, sortKey, sortDesc)
  }, [books, debouncedQuery, shelf, dedupe, sortKey, sortDesc, collectionId, recents])

  const groups = useMemo<LibraryItem[] | null>(
    () => groupingActive ? buildGroups(visible, groupBy) : null,
    [visible, groupingActive, groupBy],
  )

  const activeGroup = useMemo<BookGroup | null>(() => {
    if (!activeGroupName || !groups) return null
    return groups.find(g => 'books' in g && g.name === activeGroupName) as BookGroup | null
  }, [activeGroupName, groups])

  return {
    query, setQuery,
    shelf, setShelf,
    sortKey, setSortKey,
    sortDesc, setSortDesc,
    viewMode, setViewMode,
    dedupe, setDedupe,
    visible,
    groupBy, setGroupBy,
    groupingActive,
    groups,
    activeGroupName, setActiveGroupName,
    activeGroup,
  }
}
