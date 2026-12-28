import type { DatabaseSync } from 'node:sqlite'

/** The schema migration engine.
 *
 *  zreader is open source and runs on other people's machines — an update
 *  must NEVER break an existing install. Every schema change
 *  therefore lands here as an ADDITIVE step: a missing column is added, a
 *  missing table is created by the caller's CREATE IF NOT EXISTS batches, and
 *  anything else is an idempotent repair the caller runs after. No drops, no
 *  renames, no in-place rewrites, no assumptions about an empty database —
 *  an old database opens, gains everything it is missing, and keeps every row.
 *
 *  The runner is deliberately ALWAYS executed and always idempotent (presence
 *  checks are microseconds on SQLite): PRAGMA user_version records the
 *  schema version for diagnostics and a future fast path, but correctness
 *  never depends on it. A database copied from elsewhere, a backup restored
 *  out of order, a version that lied — all still converge to the same state. */

export interface ColumnAdd {
  table: string
  name: string
  /** full SQLite column definition, e.g. `TEXT` or `INTEGER NOT NULL DEFAULT 0` */
  type: string
}

/** Every column added after the original release schema, in the order the
 *  features shipped. New schema changes APPEND here (and bump SCHEMA_VERSION
 *  for the record). */
export const COLUMN_ADDITIONS: ColumnAdd[] = [
  // books — metadata, favorites/status, per-book reading state
  { table: 'books', name: 'publisher', type: 'TEXT' },
  { table: 'books', name: 'language', type: 'TEXT' },
  { table: 'books', name: 'published_date', type: 'TEXT' },
  { table: 'books', name: 'description', type: 'TEXT' },
  { table: 'books', name: 'series', type: 'TEXT' },
  { table: 'books', name: 'series_index', type: 'REAL' },
  { table: 'books', name: 'page_count', type: 'INTEGER' },
  { table: 'books', name: 'favorite', type: 'INTEGER' },
  { table: 'books', name: 'status', type: 'TEXT' },
  { table: 'books', name: 'meta_parsed', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'books', name: 'updated_at', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'books', name: 'completed_at', type: 'INTEGER' },
  // annotations — squiggly style + global fan-out
  { table: 'annotations', name: 'style', type: 'TEXT' },
  { table: 'annotations', name: 'global', type: 'INTEGER NOT NULL DEFAULT 0' },
  // section moods — content-hash + classifier cache invalidation
  { table: 'section_moods', name: 'content_hash', type: "TEXT NOT NULL DEFAULT ''" },
  { table: 'section_moods', name: 'classifier_key', type: "TEXT NOT NULL DEFAULT ''" },
  // ai_book_index format version — bumps invalidate stale derived indexes
  { table: 'ai_book_index', name: 'format_version', type: 'INTEGER NOT NULL DEFAULT 0' },
  // character tracker snapshots versioning
  { table: 'character_meta', name: 'profile_version', type: 'INTEGER NOT NULL DEFAULT 0' },
  // background AI jobs — progress percentage + durable retry state
  { table: 'ai_jobs', name: 'total_sections', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'ai_jobs', name: 'created_count', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'ai_jobs', name: 'retry_count', type: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'ai_jobs', name: 'next_attempt_at', type: 'INTEGER' },
  { table: 'ai_jobs', name: 'last_error_kind', type: 'TEXT' },
  // measured reading pace — seconds accumulated without forward progress,
  // so a stalled stretch stops counting toward the pace after a budget
  { table: 'book_pace', name: 'stall_seconds', type: 'INTEGER NOT NULL DEFAULT 0' },
  // duplicate-upload detection — sha256 of the stored book bytes; legacy
  // rows are hashed lazily on the first duplicate check that needs them
  { table: 'books', name: 'content_hash', type: 'TEXT' },
]

/** Bump when COLUMN_ADDITIONS (or any repair) changes, so a running instance
 *  can tell whether its database predates the current code. */
export const SCHEMA_VERSION = 3

export const tableColumns = (db: DatabaseSync, table: string): Set<string> =>
  new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
      .map(c => c.name),
  )

export interface MigrationResult {
  /** columns that were actually added on this boot (empty on a settled DB) */
  added: ColumnAdd[]
  /** the schema version the database reports now */
  version: number
}

/**
 * Bring the opened database up to the current additive schema.
 * `repairs` are the caller's idempotent data repairs (stale derived caches,
 * orphan cleanup) — they run on EVERY boot, like the presence checks.
 * Tables the caller has not created yet (the CREATE IF NOT EXISTS batches
 * own table existence) are skipped — on the real Db their CREATE statements
 * already carry every current column, so nothing is missed.
 */
export function runSchemaMigrations(
  db: DatabaseSync,
  opts: { repairs?: () => void } = {},
): MigrationResult {
  const added: ColumnAdd[] = []
  const tables = new Set(
    (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[])
      .map(r => r.name),
  )
  // group by table so each table is PRAGMAd once
  const byTable = new Map<string, ColumnAdd[]>()
  for (const col of COLUMN_ADDITIONS) {
    const list = byTable.get(col.table) ?? []
    list.push(col)
    byTable.set(col.table, list)
  }
  for (const [table, cols] of byTable) {
    if (!tables.has(table)) continue
    // PRAGMA table_info on a missing table returns an EMPTY set, not an
    // error — the sqlite_master check above is what guards the ALTER below
    const existing = tableColumns(db, table)
    for (const col of cols) {
      if (existing.has(col.name)) continue
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col.name} ${col.type}`)
      added.push(col)
    }
  }
  opts.repairs?.()
  try {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  } catch { /* diagnostics only — never fail the boot on it */ }
  return { added, version: SCHEMA_VERSION }
}
