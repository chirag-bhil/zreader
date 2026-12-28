import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, initDb, type BookRow } from './db.ts'

const dirs: string[] = []

afterEach(async () => {
  closeDb()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const bookRow = (id: string, patch: Partial<BookRow> = {}): BookRow => ({
  id,
  title: 'Finish Line',
  author: 'A',
  file: `files/${id}.epub`,
  file_mime: 'application/epub+zip',
  cover: null,
  cover_mime: null,
  size: 1,
  publisher: null,
  language: 'en',
  published_date: null,
  description: null,
  series: null,
  series_index: null,
  page_count: null,
  favorite: 0,
  status: 'reading',
  progress_cfi: null,
  progress_fraction: 1,
  updated_at: 1,
  created_at: 1,
  ...patch,
})

describe('the finish line', () => {
  it('opens a database that predates completed_at and completes an old book', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-complete-migrate-'))
    dirs.push(dir)
    const file = path.join(dir, 'zreader.db')
    const legacy = new DatabaseSync(file)
    legacy.exec(`
      CREATE TABLE books (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, file TEXT NOT NULL,
        file_mime TEXT, cover TEXT, cover_mime TEXT, size INTEGER NOT NULL DEFAULT 0,
        publisher TEXT, language TEXT, published_date TEXT, description TEXT,
        series TEXT, series_index INTEGER, page_count INTEGER, favorite INTEGER DEFAULT 0,
        status TEXT, meta_parsed INTEGER DEFAULT 0, progress_cfi TEXT, progress_fraction REAL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO books (id, title, file, size, created_at, updated_at)
        VALUES ('old-book', 'An old book', 'files/old.epub', 1, 1, 1);
    `)
    legacy.close()

    const db = initDb(dir)
    expect(db.getBook('old-book')?.title).toBe('An old book')

    const first = db.completeBook('old-book')
    expect(first.firstCompletion).toBe(true)
    expect(first.completed_at).toBeGreaterThan(0)
    // the old row gained the timestamp and kept every other column
    expect(db.getBook('old-book')?.completed_at).toBe(first.completed_at)
  })

  it('records the completion once — re-reading never re-fires or clears it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-complete-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('b'))

    const first = db.completeBook('b')
    expect(first.firstCompletion).toBe(true)

    // a re-read: progress moves, the completion is asked for again — nothing
    // about the record changes
    db.setProgress('b', 'epubcfi(/6/2)', 0.02)
    const again = db.completeBook('b')
    expect(again.firstCompletion).toBe(false)
    expect(again.completed_at).toBe(first.completed_at)
    expect(db.getBook('b')?.progress_fraction).toBe(0.02)
  })

  it('counts the measured history: time, distinct days, highlights only', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-complete-stats-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('b'))

    db.logReading('b', '2026-10-28', 3600)
    db.logReading('b', '2026-10-29', 1800)
    db.logReading('b', '2026-10-30', 0)
    db.insertAnnotation({
      id: 'h1', book_id: 'b', cfi: 'epubcfi(/6/4)', kind: 'highlight',
      color: 'yellow', note: null, excerpt: 'a good line', style: null,
      global: 0, created_at: 1, updated_at: 1,
    })
    db.insertAnnotation({
      id: 'u1', book_id: 'b', cfi: 'epubcfi(/6/6)', kind: 'underline',
      color: 'gray', note: null, excerpt: 'a wavy bit', style: 'squiggly',
      global: 0, created_at: 1, updated_at: 1,
    })

    expect(db.getBookCompletionStats('b')).toEqual({
      seconds: 5400, days: 2, highlights: 1,
    })
  })

  it('offers the next volume in the series, case-insensitively, and stops at the last', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zreader-complete-series-'))
    dirs.push(dir)
    const db = initDb(dir)
    db.insertBook(bookRow('v1', { title: 'Book One', series: 'Sample Saga', series_index: 1 }))
    db.insertBook(bookRow('v2', { title: 'Book Two', series: 'sample saga', series_index: 2 }))
    db.insertBook(bookRow('v3', { title: 'Book Three', series: 'Sample Saga', series_index: 3 }))
    db.insertBook(bookRow('standalone', { title: 'On Its Own' }))

    expect(db.getNextInSeries('v1')?.id).toBe('v2')
    expect(db.getNextInSeries('v2')?.id).toBe('v3')
    // the last volume has no next; neither does a standalone
    expect(db.getNextInSeries('v3')).toBeNull()
    expect(db.getNextInSeries('standalone')).toBeNull()

    // a book with no index continues from the earliest-numbered other volume
    db.insertBook(bookRow('unindexed', { title: 'Book ??', series: 'Sample Saga' }))
    expect(db.getNextInSeries('unindexed')?.id).toBe('v1')
  })
})
