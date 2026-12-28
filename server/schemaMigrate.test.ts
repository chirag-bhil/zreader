import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, initDb } from './db.ts'
import { COLUMN_ADDITIONS, SCHEMA_VERSION, runSchemaMigrations, tableColumns } from './schema.ts'

afterEach(() => closeDb())

// Reported: "develop one backend engine that handles database and books that
// can handle updates — a new update should be in a way that all previous
// instances running this app can fit with it." These tests pin the contract:
// an old-shaped database opens, gains every missing column, keeps every row,
// and re-opening is idempotent.

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'zreader-migrate-'))

/** the books table EXACTLY as the original release created it — every column
 *  in COLUMN_ADDITIONS is missing, which is what a pre-metadata install had */
const createOldBooks = (db: DatabaseSync) => {
  db.exec(`
    CREATE TABLE books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      file TEXT NOT NULL,
      file_mime TEXT NOT NULL,
      cover TEXT,
      cover_mime TEXT,
      size INTEGER NOT NULL,
      progress_cfi TEXT,
      progress_fraction REAL,
      created_at INTEGER NOT NULL
    )
  `)
  db.exec(`
    CREATE TABLE annotations (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      color TEXT,
      excerpt TEXT,
      note TEXT,
      cfi TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `)
}

const OLD_BOOK_ROW = {
  id: 'old-1',
  title: 'An old book',
  author: 'An old author',
  file: 'files/old.epub',
  file_mime: 'application/epub+zip',
  cover: 'covers/old.jpg',
  cover_mime: 'image/jpeg',
  size: 12345,
  progress_cfi: 'epubcfi(/6/4)',
  progress_fraction: 0.42,
  created_at: 1700000000000,
}

describe('runSchemaMigrations (the additive migration engine)', () => {
  it('an old-shaped database gains every missing column and keeps every row', async () => {
    const dir = await tmp()
    try {
      const old = new DatabaseSync(path.join(dir, 'zreader.db'))
      createOldBooks(old)
      old.prepare(`INSERT INTO books (
        id, title, author, file, file_mime, cover, cover_mime, size,
        progress_cfi, progress_fraction, created_at
      ) VALUES (
        $id, $title, $author, $file, $file_mime, $cover, $cover_mime, $size,
        $progress_cfi, $progress_fraction, $created_at
      )`).run(OLD_BOOK_ROW)
      old.close()

      initDb(dir)
      const db = new DatabaseSync(path.join(dir, 'zreader.db'))
      const cols = tableColumns(db, 'books')
      for (const col of COLUMN_ADDITIONS.filter(c => c.table === 'books')) {
        expect(cols.has(col.name), `books.${col.name} should exist after migration`).toBe(true)
      }
      // the pre-existing row survived untouched
      const row = db.prepare('SELECT * FROM books WHERE id = ?').get('old-1') as Record<string, unknown>
      expect(row.title).toBe('An old book')
      expect(row.progress_fraction).toBeCloseTo(0.42)
      expect(row.created_at).toBe(OLD_BOOK_ROW.created_at)
      // defaulted additions got sane values, not garbage
      expect(row.meta_parsed).toBe(0)
      expect(row.updated_at).toBe(0)
      db.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('re-opening a migrated database is idempotent', async () => {
    const dir = await tmp()
    try {
      const old = new DatabaseSync(path.join(dir, 'zreader.db'))
      createOldBooks(old)
      old.prepare(`INSERT INTO books (id, title, author, file, file_mime, size, created_at)
        VALUES ('old-1', 'An old book', '', 'files/old.epub', 'application/epub+zip', 1, 1)`).run()
      old.close()

      initDb(dir)
      closeDb()
      initDb(dir)
      const db = new DatabaseSync(path.join(dir, 'zreader.db'))
      expect((db.prepare('SELECT COUNT(*) AS n FROM books').get() as { n: number }).n).toBe(1)
      const ver = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
      expect(ver).toBe(SCHEMA_VERSION)
      db.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('a database that is not even a zreader schema is left openable', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE something_else (id TEXT PRIMARY KEY)')
    const r = runSchemaMigrations(db)
    // tables the runner does not know are untouched; known-but-missing tables
    // are skipped (their CREATE batches own them) — no crash, version recorded
    expect(r.version).toBe(SCHEMA_VERSION)
    expect((db.prepare('SELECT COUNT(*) AS n FROM something_else').get() as { n: number }).n).toBe(0)
    db.close()
  })

  it('repairs run on every boot, even when no columns are missing', () => {
    const db = new DatabaseSync(':memory:')
    let repairRuns = 0
    runSchemaMigrations(db, { repairs: () => { repairRuns++ } })
    runSchemaMigrations(db, { repairs: () => { repairRuns++ } })
    expect(repairRuns).toBe(2)
    db.close()
  })
})
