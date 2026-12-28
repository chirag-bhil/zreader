import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { runSchemaMigrations } from './schema.ts'

export const AI_INDEX_FORMAT_VERSION = 3

/** How many seconds of no-forward-progress a single stalled stretch may
    contribute to the measured reading pace (see recordReadingPace). Two
    minutes of dwelling on the same page still counts; the rest of a
    highlight/note/settings session does not. */
export const PACE_STALL_BUDGET_SECONDS = 120

/** book_pace rows last measured before this instant used the pre-stall-budget
    accounting (every visible-active second counted as reading) — the boot
    repair re-baselines them, because no amount of new reading dilutes a
    poisoned denominator in reasonable time. */
export const PACE_REPAIR_CUTOFF = Date.parse('2026-10-31T00:00:00Z')

const SEARCH_CACHE = new Map<string, { hits: { id: number; section_index: number; chapter: string; char_start: number; char_end: number; text: string; score: number }[]; ts: number }>()
const SEARCH_CACHE_MAX = 100
const SEARCH_CACHE_TTL = 5 * 60 * 1000

export interface BookRow {
  id: string
  title: string
  author: string
  file: string
  file_mime: string
  cover: string | null
  cover_mime: string | null
  size: number
  publisher: string | null
  language: string | null
  published_date: string | null
  description: string | null
  series: string | null
  series_index: number | null
  page_count: number | null
  favorite: number
  status: string | null
  meta_parsed?: number
  progress_cfi: string | null
  progress_fraction: number | null
  /** when the reader first reached the end — sticky forever; re-reading a
   *  finished book never clears or re-fires it */
  completed_at?: number | null
  /** sha256 of the stored book bytes (TXT: the original upload) — duplicate
   *  upload detection; legacy rows are hashed lazily and persisted */
  content_hash?: string | null
  updated_at: number
  created_at: number
}

export interface AnnotationRow {
  id: string
  book_id: string
  cfi: string
  kind: 'highlight' | 'underline'
  color: string | null
  note: string | null
  excerpt: string | null
  /** 'squiggly' renders the underline as a wavy line (kind stays underline) */
  style: string | null
  /** 1 = apply to every text occurrence in the book */
  global: number
  created_at: number
  updated_at: number
}

export interface BookmarkRow {
  id: string
  book_id: string
  cfi: string
  label: string
  created_at: number
}

export interface CollectionRow {
  id: string
  name: string
  created_at: number
}

export interface MembershipRow {
  collection_id: string
  book_id: string
}

export interface TagRow {
  id: string
  name: string
  created_at: number
}

export interface TagMembershipRow {
  tag_id: string
  book_id: string
}

export interface FontRow {
  id: string
  name: string
  file: string
  mime: string
  size: number
  created_at: number
}

export interface AiChatRow {
  id: string
  book_id: string
  title: string
  created_at: number
  updated_at: number
  preview: string | null
  count: number
}

export interface AiJobRow {
  id: string
  book_id: string
  kind: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  status_text: string
  current_section: number
  allow_spoilers: number
  done: number
  failed: number
  through_section: number
  /** chapters this job intends to read, so progress can be a percentage */
  total_sections: number
  /** characters written by this job so far */
  created_count: number
  /** number of transient failures already deferred for this job */
  retry_count: number
  /** epoch milliseconds when the next attempt may start */
  next_attempt_at: number | null
  /** last classified failure, retained for the status UI */
  last_error_kind: string | null
  result_json: string | null
  error: string | null
  created_at: number
  updated_at: number
}

export interface PromptRow {
  id: string
  kind: string
  name: string
  template: string
  created_at: number
}

export interface AiChatMessageRow {
  id: string
  chat_id: string
  role: 'user' | 'assistant'
  content: string
  context: string | null
  created_at: number
}

export interface BookNoteRow {
  id: string
  book_id: string
  content: string
  created_at: number
  updated_at: number
}

export interface ProofreadRuleRow {
  id: string
  book_id: string | null
  pattern: string
  replacement: string
  case_sensitive: number
  whole_word: number
  is_regex: number
  enabled: number
  rule_order: number
  created_at: number
  updated_at: number
}

export interface SectionMoodRow {
  book_id: string
  section_index: number
  mood: string
  intensity: number
  source: 'ai' | 'local'
  content_hash: string
  classifier_key: string
  created_at: number
}

export interface BookCharacterRow {
  id: string
  book_id: string
  name: string
  norm: string
  aliases: string
  description: string
  user_description: string | null
  user_name: string | null
  first_section: number | null
  last_section: number | null
  mention_count: number
  created_at: number
  updated_at: number
}

export interface CharacterProfileRow {
  book_id: string
  character_id: string
  section_index: number
  name: string
  aliases: string
  description: string
  first_section: number | null
  last_section: number | null
  mention_count: number
  created_at: number
}

export interface MoodContextRow {
  book_id: string
  section_index: number
  context_hash: string
  mood: string
  intensity: number
  source: 'ai' | 'local'
  classifier_key: string
  created_at: number
}

export interface DialogueSegment {
  quote: string
  speaker: string
  speakerId: string | null
}

export interface BookVoiceRow {
  book_id: string
  narrator_voice: string | null
  voice_map: string
  theatre_enabled: number
  updated_at: number
}

class Db {
  db: DatabaseSync

  constructor(dataDir: string) {
    this.db = new DatabaseSync(path.join(dataDir, 'zreader.db'))
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA synchronous = NORMAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS books (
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
        created_at INTEGER NOT NULL,
        publisher TEXT,
        language TEXT,
        published_date TEXT,
        description TEXT,
        series TEXT,
        series_index REAL,
        page_count INTEGER,
        favorite INTEGER,
        status TEXT,
        meta_parsed INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        content_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        cfi TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('highlight', 'underline')),
        color TEXT,
        note TEXT,
        excerpt TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_annotations_book ON annotations(book_id);
      CREATE TABLE IF NOT EXISTS bookmarks (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        cfi TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id);
      CREATE TABLE IF NOT EXISTS collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS book_collections (
        collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (collection_id, book_id)
      );
      CREATE INDEX IF NOT EXISTS idx_book_collections_book ON book_collections(book_id);
      CREATE TABLE IF NOT EXISTS tags (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS book_tags (
        tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (tag_id, book_id)
      );
      CREATE INDEX IF NOT EXISTS idx_book_tags_book ON book_tags(book_id);
      CREATE TABLE IF NOT EXISTS fonts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        file TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_chats (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_chats_book ON ai_chats(book_id);
      CREATE TABLE IF NOT EXISTS ai_chat_messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        context TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_msgs_chat ON ai_chat_messages(chat_id, created_at);
      CREATE TABLE IF NOT EXISTS ai_jobs (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        status_text TEXT NOT NULL,
        current_section INTEGER NOT NULL DEFAULT 0,
        allow_spoilers INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        through_section INTEGER NOT NULL DEFAULT -1,
        total_sections INTEGER NOT NULL DEFAULT 0,
        created_count INTEGER NOT NULL DEFAULT 0,
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER,
        last_error_kind TEXT,
        result_json TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_jobs_status ON ai_jobs(status, updated_at);
      CREATE INDEX IF NOT EXISTS idx_ai_jobs_book ON ai_jobs(book_id, updated_at);
      CREATE TABLE IF NOT EXISTS book_notes (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_book_notes_book ON book_notes(book_id);
      CREATE TABLE IF NOT EXISTS proofread_rules (
        id TEXT PRIMARY KEY,
        book_id TEXT,
        pattern TEXT NOT NULL,
        replacement TEXT NOT NULL DEFAULT '',
        case_sensitive INTEGER NOT NULL DEFAULT 1,
        whole_word INTEGER NOT NULL DEFAULT 1,
        is_regex INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        rule_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_proofread_book ON proofread_rules(book_id);
      CREATE TABLE IF NOT EXISTS section_moods (
        book_id TEXT NOT NULL,
        section_index INTEGER NOT NULL,
        mood TEXT NOT NULL,
        intensity REAL NOT NULL,
        source TEXT NOT NULL,
        content_hash TEXT NOT NULL DEFAULT '',
        classifier_key TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (book_id, section_index)
      );
    `)
    this.migrate()
  }

  private migrate() {
    // the additive-only migration engine (server/schema.ts): the column list
    // there is the single place a schema change lands. The runner is always
    // executed and always idempotent, so an old database gains everything it
    // is missing on any boot, and a settled one costs a few PRAGMAs.
    const { added } = runSchemaMigrations(this.db, { repairs: () => this.migrationRepairs() })
    for (const col of added) {
      console.log(`[db] schema migration: added ${col.table}.${col.name}`)
    }
    this.createDerivedTables()
  }

  /** idempotent data repairs — run on every boot, never destructive to user
   *  data: they only clear DERIVED state that the app will rebuild itself. */
  private migrationRepairs() {
    // purge any stale indexes left from before the fix (they were truncated
    // to 900 chars/section — ~97% loss). They will be rebuilt on next open.
    try {
      this.db.exec(`DELETE FROM ai_chunks_fts WHERE book_id IN (SELECT book_id FROM ai_book_index WHERE format_version != ${AI_INDEX_FORMAT_VERSION})`)
      this.db.exec(`DELETE FROM ai_chunks WHERE book_id IN (SELECT book_id FROM ai_book_index WHERE format_version != ${AI_INDEX_FORMAT_VERSION})`)
      this.db.exec(`DELETE FROM ai_book_index WHERE format_version != ${AI_INDEX_FORMAT_VERSION}`)
      SEARCH_CACHE.clear()
    } catch {
      // tables may not exist yet on fresh installs
    }
    this.repairReadingPace()
  }

  /** v0.10.1 (2026-10-31) introduced the pace stall budget. book_pace rows
   *  measured before it credited every visible-active second — annotation
   *  sessions collapsed the measured pace and made time-left absurd ("a
   *  two-hour chapter"). This repair re-baselines those rows at the book's
   *  current position, exactly like the reader's own "Re-measure from now";
   *  measurement restarts from fresh, budget-bounded reading. Idempotent: a
   *  re-baselined row's updated_at moves past the cutoff, so it is never
   *  repaired twice. Derived state only — books, progress, reading_log and
   *  annotations are untouched. */
  repairReadingPace() {
    let rows: { book_id: string; fraction: number }[]
    try {
      rows = this.db.prepare(`
        SELECT bp.book_id AS book_id, COALESCE(b.progress_fraction, 0) AS fraction
        FROM book_pace bp LEFT JOIN books b ON b.id = bp.book_id
        WHERE bp.updated_at < ?
      `).all(PACE_REPAIR_CUTOFF) as unknown as { book_id: string; fraction: number }[]
    } catch {
      // derived tables may not exist yet on fresh installs (constructor order)
      return
    }
    for (const row of rows) {
      this.db.prepare(`
        UPDATE book_pace
        SET seconds = 0, fraction = 0, baseline_fraction = ?, max_fraction = ?, stall_seconds = 0, updated_at = ?
        WHERE book_id = ?
      `).run(row.fraction, row.fraction, Date.now(), row.book_id)
    }
    if (rows.length) {
      console.log(`[db] reading-pace repair: re-baselined ${rows.length} book(s) measured before the stall-budget fix`)
    }
  }

  /** the later-generation tables (reading stats, AI caches, character
   *  tracker, theatre mode) — CREATE IF NOT EXISTS, so old databases gain
   *  them empty and keep every row */
  private createDerivedTables() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS discover_wishlist (
        key TEXT PRIMARY KEY,
        metadata TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS discover_preferences (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS discover_feedback (
        key TEXT PRIMARY KEY,
        metadata TEXT NOT NULL,
        preference TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reading_log (
        book_id TEXT NOT NULL,
        day TEXT NOT NULL,
        seconds INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (book_id, day)
      );
      /* Forward progress bought by logged reading time. reading_log alone
         cannot tell whether a book was started at 0% or at 60%, so dividing
         total seconds by current progress under-estimated the pace of every
         book picked up mid-way. This table records the *advance* the reader
         actually made, which is what the time-left estimate needs. */
      CREATE TABLE IF NOT EXISTS book_pace (
        book_id TEXT PRIMARY KEY,
        seconds INTEGER NOT NULL DEFAULT 0,
        fraction REAL NOT NULL DEFAULT 0,
        baseline_fraction REAL,
        max_fraction REAL,
        stall_seconds INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS book_settings (
        book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        settings TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        template TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mood_contexts (
        book_id TEXT NOT NULL,
        section_index INTEGER NOT NULL,
        context_hash TEXT NOT NULL,
        mood TEXT NOT NULL,
        intensity REAL NOT NULL,
        source TEXT NOT NULL,
        classifier_key TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (book_id, section_index, context_hash, classifier_key)
      );
      CREATE INDEX IF NOT EXISTS idx_mood_contexts_book
        ON mood_contexts(book_id, section_index);
      CREATE TABLE IF NOT EXISTS ai_book_index (
        book_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        chunk_count INTEGER NOT NULL,
        total_chars INTEGER NOT NULL,
        indexed_at INTEGER NOT NULL,
        format_version INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (book_id)
      );
      /* Answers the app already paid for: the same word in the same place,
         the same summary of the same part of the book. The key carries the
         model, the prompt and the spoiler gate, so a cached full-book answer
         can never be served to a spoiler-free reader. */
      CREATE TABLE IF NOT EXISTS ai_cache (
        book_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (book_id, kind, cache_key)
      );
      CREATE INDEX IF NOT EXISTS idx_ai_cache_created
        ON ai_cache(created_at);
      /* What the provider said each call cost. A row exists for every call;
         the token counts are zero when the provider reported no usage (the
         reported column says so), and the cost is NULL unless the provider
         knows it. */
      CREATE TABLE IF NOT EXISTS ai_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        book_id TEXT,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL,
        reported INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_ai_usage_at ON ai_usage(at);
      CREATE INDEX IF NOT EXISTS idx_ai_usage_book ON ai_usage(book_id, at);
      CREATE TABLE IF NOT EXISTS ai_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id TEXT NOT NULL,
        section_index INTEGER NOT NULL,
        chapter TEXT NOT NULL DEFAULT '',
        chunk_index INTEGER NOT NULL,
        char_start INTEGER NOT NULL,
        char_end INTEGER NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_chunks_book
        ON ai_chunks(book_id, section_index, char_start);
      CREATE VIRTUAL TABLE IF NOT EXISTS ai_chunks_fts USING fts5(
        text,
        chunk_id UNINDEXED,
        book_id UNINDEXED
      );
      CREATE TABLE IF NOT EXISTS book_characters (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL,
        name TEXT NOT NULL,
        norm TEXT NOT NULL,
        aliases TEXT NOT NULL DEFAULT '[]',
        description TEXT NOT NULL DEFAULT '',
        user_description TEXT,
        user_name TEXT,
        first_section INTEGER,
        last_section INTEGER,
        mention_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(book_id, norm)
      );
      CREATE INDEX IF NOT EXISTS idx_book_characters_book
        ON book_characters(book_id);
      CREATE TABLE IF NOT EXISTS character_appearances (
        character_id TEXT NOT NULL REFERENCES book_characters(id) ON DELETE CASCADE,
        section_index INTEGER NOT NULL,
        mentions INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (character_id, section_index)
      );
      CREATE TABLE IF NOT EXISTS character_meta (
        book_id TEXT PRIMARY KEY,
        extracted_through INTEGER NOT NULL DEFAULT -1,
        content_hash TEXT NOT NULL DEFAULT '',
        profile_version INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS character_profiles (
        book_id TEXT NOT NULL,
        character_id TEXT NOT NULL REFERENCES book_characters(id) ON DELETE CASCADE,
        section_index INTEGER NOT NULL,
        name TEXT NOT NULL,
        aliases TEXT NOT NULL DEFAULT '[]',
        description TEXT NOT NULL DEFAULT '',
        first_section INTEGER,
        last_section INTEGER,
        mention_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (character_id, section_index)
      );
      CREATE INDEX IF NOT EXISTS idx_character_profiles_position
        ON character_profiles(book_id, character_id, section_index);
      CREATE TABLE IF NOT EXISTS book_voices (
        book_id TEXT PRIMARY KEY,
        narrator_voice TEXT,
        voice_map TEXT NOT NULL DEFAULT '{}',
        theatre_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS section_dialogues (
        book_id TEXT NOT NULL,
        section_index INTEGER NOT NULL,
        content_hash TEXT NOT NULL DEFAULT '',
        segments TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'ready',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (book_id, section_index)
      );
    `)
    // a book deleted before ai indexing existed left orphaned chats — clean
    // them once here; cheap and idempotent (messages cascade via FK)
    this.db.exec(`
      DELETE FROM ai_chats WHERE book_id NOT IN (SELECT id FROM books);
    `)
  }

  /* ---------- reading stats / streaks ---------- */

  logReading(bookId: string, day: string, seconds: number) {
    this.db.prepare(`
      INSERT INTO reading_log (book_id, day, seconds)
      VALUES (?, ?, ?)
      ON CONFLICT (book_id, day) DO UPDATE SET seconds = seconds + excluded.seconds
    `).run(bookId, day, seconds)
  }

  getReadingLog(): { book_id: string; day: string; seconds: number }[] {
    return this.db.prepare('SELECT book_id, day, seconds FROM reading_log')
      .all() as unknown as { book_id: string; day: string; seconds: number }[]
  }

  /** Add a heartbeat's seconds and the forward progress it bought. The first
   *  heartbeat only records a baseline: the fraction at that moment is where
   *  measurement starts, so time spent before tracking existed can't be
   *  blamed on the pages read now. Progress that goes backwards is ignored
   *  (rereading shouldn't make the book look shorter), and a jump back below
   *  the furthest point waits until the reader passes that point again.
   *
   *  Seconds only buy pace credit while the book moves forward. Time with no
   *  forward progress (highlighting, note editing, popups, staring at a page)
   *  is real reading time for the STATS, but crediting all of it to the pace
   *  let a single annotation-heavy session collapse the measured speed and
   *  claim a two-hour chapter. A stretch of stalled time contributes up to
   *  PACE_STALL_BUDGET_SECONDS, then stops counting until the book advances
   *  again — which is what refills the budget. */
  recordReadingPace(bookId: string, seconds: number, fraction: number, maxAdvance = 0.05) {
    const row = this.db.prepare(
      'SELECT seconds, fraction, max_fraction, stall_seconds FROM book_pace WHERE book_id = ?')
      .get(bookId) as { seconds: number; fraction: number; max_fraction: number | null; stall_seconds: number | null } | undefined
    if (!row) {
      this.db.prepare(`
        INSERT INTO book_pace (book_id, seconds, fraction, baseline_fraction, max_fraction, updated_at)
        VALUES (?, ?, 0, ?, ?, ?)
      `).run(bookId, Math.min(seconds, PACE_STALL_BUDGET_SECONDS), fraction, fraction, Date.now())
      return
    }
    const max = typeof row.max_fraction === 'number' && Number.isFinite(row.max_fraction)
      ? row.max_fraction
      : fraction
    const rawAdvance = fraction - max
    const stalled = Math.max(0, row.stall_seconds ?? 0)
    // credit this beat only up to the unused part of the stall budget
    const credit = Math.min(seconds, Math.max(0, PACE_STALL_BUDGET_SECONDS - stalled))
    const stallAfter = rawAdvance > 0 ? 0 : stalled + seconds
    // A TOC tap, search jump or slider drag is not reading speed. Move the
    // anchor to the new location but don't credit the distance.
    if (rawAdvance > maxAdvance) {
      this.db.prepare(`
        UPDATE book_pace SET seconds = seconds + ?, max_fraction = ?, stall_seconds = 0, updated_at = ?
        WHERE book_id = ?
      `).run(credit, fraction, Date.now(), bookId)
      return
    }
    // round to 9 decimals so 0.3 - 0.2 doesn't accumulate float dust in a
    // value that is displayed as a reading pace
    const advance = Math.max(0, Math.round(rawAdvance * 1e9) / 1e9)
    const nextFraction = Math.round((row.fraction + advance) * 1e9) / 1e9
    this.db.prepare(`
      UPDATE book_pace
      SET seconds = seconds + ?, fraction = ?, max_fraction = ?, stall_seconds = ?, updated_at = ?
      WHERE book_id = ?
    `).run(credit, nextFraction, Math.max(max, fraction), stallAfter, Date.now(), bookId)
  }

  /** Start the pace measurement over from the book's current position: the
   *  reader asked for it (the "re-measure from now" control), so everything
   *  measured so far — including a poisoned pre-fix estimate — is discarded
   *  and the baseline moves to where the reader is now. */
  resetBookPace(bookId: string, currentFraction: number | null) {
    const base = typeof currentFraction === 'number' && Number.isFinite(currentFraction)
      ? currentFraction
      : 0
    const existing = this.db.prepare('SELECT book_id FROM book_pace WHERE book_id = ?').get(bookId)
    if (existing) {
      this.db.prepare(`
        UPDATE book_pace
        SET seconds = 0, fraction = 0, baseline_fraction = ?, max_fraction = ?, stall_seconds = 0, updated_at = ?
        WHERE book_id = ?
      `).run(base, base, Date.now(), bookId)
      return
    }
    this.db.prepare(`
      INSERT INTO book_pace (book_id, seconds, fraction, baseline_fraction, max_fraction, updated_at)
      VALUES (?, 0, 0, ?, ?, ?)
    `).run(bookId, base, base, Date.now())
  }

  getReadingPaces(): { book_id: string; seconds: number; fraction: number }[] {
    return this.db.prepare('SELECT book_id, seconds, fraction FROM book_pace')
      .all() as unknown as { book_id: string; seconds: number; fraction: number }[]
  }

  /* ---------- per-book settings ---------- */

  getBookSettings(bookId: string): Record<string, unknown> {
    const row = this.db.prepare(
      'SELECT settings FROM book_settings WHERE book_id = ?',
    ).get(bookId) as { settings: string } | undefined
    if (!row) return {}
    try {
      const parsed = JSON.parse(row.settings) as unknown
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
    } catch {
      return {}
    }
  }

  setBookSettings(bookId: string, settings: Record<string, unknown>) {
    this.db.prepare(`
      INSERT INTO book_settings (book_id, settings, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT (book_id) DO UPDATE SET
        settings = excluded.settings, updated_at = excluded.updated_at
    `).run(bookId, JSON.stringify(settings), Date.now())
  }

  clearBookSettings(bookId: string) {
    this.db.prepare('DELETE FROM book_settings WHERE book_id = ?').run(bookId)
  }

  listBooks(): BookRow[] {
    return this.db.prepare('SELECT * FROM books ORDER BY created_at DESC')
      .all() as unknown as BookRow[]
  }

  getBook(id: string): BookRow | undefined {
    return this.db.prepare('SELECT * FROM books WHERE id = ?').get(id) as
      | BookRow
      | undefined
  }

  insertBook(row: BookRow) {
    this.db.prepare(`
      INSERT INTO books (id, title, author, file, file_mime, cover,
        cover_mime, size, publisher, language, published_date, description,
        series, series_index, page_count, favorite, status, meta_parsed, created_at, content_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.title, row.author, row.file, row.file_mime, row.cover,
      row.cover_mime, row.size, row.publisher, row.language, row.published_date,
      row.description, row.series, row.series_index, row.page_count,
      row.favorite ?? 0, row.status ?? null, row.meta_parsed ?? 0, row.created_at,
      row.content_hash ?? null)
  }

  /** Books whose stored bytes are exactly `size` long — the size prefilter
   *  for duplicate-upload checks (identical content always means identical
   *  size, so everything else can be skipped without hashing). */
  listBooksBySize(size: number): BookRow[] {
    return this.db.prepare('SELECT * FROM books WHERE size = ?').all(size) as unknown as BookRow[]
  }

  setContentHash(id: string, hash: string) {
    this.db.prepare('UPDATE books SET content_hash = ? WHERE id = ?').run(hash, id)
  }

  updateBookMeta(id: string, patch: {
    title?: string
    author?: string
    publisher?: string | null
    language?: string | null
    published_date?: string | null
    description?: string | null
    series?: string | null
    series_index?: number | null
    page_count?: number | null
    favorite?: number
    status?: string | null
  }) {
    const sets: string[] = []
    const vals: (string | number | null)[] = []
    const push = (key: string, value: unknown) => {
      sets.push(`${key} = ?`)
      vals.push(value as string | number | null)
    }
    if (patch.title !== undefined) push('title', patch.title)
    if (patch.author !== undefined) push('author', patch.author)
    if (patch.publisher !== undefined) push('publisher', patch.publisher)
    if (patch.language !== undefined) push('language', patch.language)
    if (patch.published_date !== undefined) push('published_date', patch.published_date)
    if (patch.description !== undefined) push('description', patch.description)
    if (patch.series !== undefined) push('series', patch.series)
    if (patch.series_index !== undefined) push('series_index', patch.series_index)
    if (patch.page_count !== undefined) push('page_count', patch.page_count)
    if (patch.favorite !== undefined) push('favorite', patch.favorite ? 1 : 0)
    if (patch.status !== undefined) push('status', patch.status)
    if (!sets.length) return
    this.db.prepare(`UPDATE books SET ${sets.join(', ')} WHERE id = ?`)
      .run(...vals, id)
  }

  setCover(id: string, rel: string, mime: string) {
    this.db.prepare('UPDATE books SET cover = ?, cover_mime = ? WHERE id = ?')
      .run(rel, mime, id)
  }

  markMetaParsed(id: string) {
    this.db.prepare('UPDATE books SET meta_parsed = 1 WHERE id = ?').run(id)
  }

  setProgress(id: string, cfi: string | null, fraction: number | null) {
    // float dust guard: a fraction of Number.EPSILON is not reading — once
    // stored it silently moved a never-opened book off the Unread shelf
    // (the client rule used to test === 0). Nothing below a thousandth of a
    // book counts as started.
    if (fraction != null && fraction > 0 && fraction < 1e-9) fraction = 0
    this.db.prepare(
      'UPDATE books SET progress_cfi = ?, progress_fraction = ?, updated_at = ? WHERE id = ?')
      .run(cfi, fraction, Date.now(), id)
  }

  /** Record the first arrival at the end of a book. Idempotent: the timestamp
   *  is written once and never cleared — re-reading a finished book must not
   *  re-fire the completion moment or lose the fact that it was finished. */
  completeBook(bookId: string): { firstCompletion: boolean; completed_at: number | null } {
    const row = this.db.prepare('SELECT completed_at FROM books WHERE id = ?')
      .get(bookId) as { completed_at: number | null } | undefined
    if (!row) return { firstCompletion: false, completed_at: null }
    if (row.completed_at) return { firstCompletion: false, completed_at: row.completed_at }
    const now = Date.now()
    this.db.prepare('UPDATE books SET completed_at = ? WHERE id = ?').run(now, bookId)
    return { firstCompletion: true, completed_at: now }
  }

  /** The numbers the completion moment shows, straight from the reader's own
   *  history. Underlines are not highlights; days count only logged time. */
  getBookCompletionStats(bookId: string): { seconds: number; days: number; highlights: number } {
    const seconds = (this.db.prepare(
      'SELECT COALESCE(SUM(seconds), 0) AS s FROM reading_log WHERE book_id = ?')
      .get(bookId) as { s: number }).s
    const days = (this.db.prepare(
      'SELECT COUNT(DISTINCT day) AS d FROM reading_log WHERE book_id = ? AND seconds > 0')
      .get(bookId) as { d: number }).d
    const highlights = (this.db.prepare(
      "SELECT COUNT(*) AS c FROM annotations WHERE book_id = ? AND kind = 'highlight'")
      .get(bookId) as { c: number }).c
    return { seconds, days, highlights }
  }

  /** The next volume of the same series, by series_index (case-insensitive
   *  series match). A book with no index continues from the earliest-numbered
   *  other volume; the last volume (or a standalone) has no next. */
  getNextInSeries(bookId: string): {
    id: string; title: string; author: string | null; series_index: number | null
    progress_fraction: number | null; cover: string | null
  } | null {
    const book = this.db.prepare('SELECT series, series_index FROM books WHERE id = ?')
      .get(bookId) as { series: string | null; series_index: number | null } | undefined
    if (!book?.series) return null
    const cols = 'id, title, author, series_index, progress_fraction, cover'
    const row = book.series_index != null
      ? this.db.prepare(`
          SELECT ${cols} FROM books
          WHERE series = ? COLLATE NOCASE AND id != ?
            AND series_index IS NOT NULL AND series_index > ?
          ORDER BY series_index ASC LIMIT 1
        `).get(book.series, bookId, book.series_index)
      : this.db.prepare(`
          SELECT ${cols} FROM books
          WHERE series = ? COLLATE NOCASE AND id != ? AND series_index IS NOT NULL
          ORDER BY series_index ASC LIMIT 1
        `).get(book.series, bookId)
    return (row ?? null) as {
      id: string; title: string; author: string | null; series_index: number | null
      progress_fraction: number | null; cover: string | null
    } | null
  }

  deleteBook(id: string) {
    // reading_log / section_moods / proofread_rules predate FK cascades —
    // clean them up explicitly so deleted books leave no orphan rows
    this.db.prepare('DELETE FROM reading_log WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM book_pace WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM section_moods WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM mood_contexts WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM proofread_rules WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_chunks WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_chunks_fts WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_book_index WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM book_characters WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM character_meta WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM book_voices WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM section_dialogues WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_chats WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_cache WHERE book_id = ?').run(id)
    this.db.prepare('DELETE FROM books WHERE id = ?').run(id)
  }

  /* ---------- the answer cache ---------- */

  getAiCache(bookId: string, kind: string, cacheKey: string): { payload: string; created_at: number } | null {
    const row = this.db.prepare(
      'SELECT payload, created_at FROM ai_cache WHERE book_id = ? AND kind = ? AND cache_key = ?',
    ).get(bookId, kind, cacheKey) as { payload: string; created_at: number } | undefined
    return row ?? null
  }

  setAiCache(bookId: string, kind: string, cacheKey: string, payload: string): void {
    this.db.prepare(`
      INSERT INTO ai_cache (book_id, kind, cache_key, payload, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (book_id, kind, cache_key) DO UPDATE SET
        payload = excluded.payload, created_at = excluded.created_at
    `).run(bookId, kind, cacheKey, payload, Date.now())
  }

  /** drop the entries that are too old, and keep the table bounded */
  purgeAiCache(maxAgeMs: number, maxRows = 2_000): void {
    const cutoff = Date.now() - maxAgeMs
    this.db.prepare('DELETE FROM ai_cache WHERE created_at < ?').run(cutoff)
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM ai_cache').get() as { n: number }
    if (count.n > maxRows) {
      this.db.prepare(`
        DELETE FROM ai_cache WHERE (book_id, kind, cache_key) IN (
          SELECT book_id, kind, cache_key FROM ai_cache
          ORDER BY created_at ASC LIMIT ?
        )
      `).run(count.n - maxRows)
    }
  }

  clearAiCache(bookId: string): void {
    this.db.prepare('DELETE FROM ai_cache WHERE book_id = ?').run(bookId)
  }

  /** drop ONE expired answer — the rest of the book's cache stays good */
  deleteAiCacheEntry(bookId: string, kind: string, cacheKey: string): void {
    this.db.prepare('DELETE FROM ai_cache WHERE book_id = ? AND kind = ? AND cache_key = ?')
      .run(bookId, kind, cacheKey)
  }

  countAiCache(bookId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM ai_cache WHERE book_id = ?').get(bookId) as { n: number }
    return row.n
  }

  /* ---------- what the AI cost ---------- */

  recordAiUsage(row: {
    at: number
    kind: string
    provider: string
    model: string
    book_id?: string | null
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
    cost_usd: number | null
    reported: number
  }): void {
    this.db.prepare(`
      INSERT INTO ai_usage (at, kind, provider, model, book_id, prompt_tokens,
        completion_tokens, total_tokens, cost_usd, reported)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.at, row.kind, row.provider, row.model, row.book_id ?? null,
      row.prompt_tokens, row.completion_tokens, row.total_tokens, row.cost_usd, row.reported,
    )
  }

  /** the rollup the reader sees — tokens only where a provider reported them */
  aiUsageRollup(sinceMs = 0): {
    requests: number
    reportedCalls: number
    promptTokens: number
    completionTokens: number
    totalTokens: number
    costUsd: number | null
    books: { book_id: string; requests: number; total_tokens: number }[]
  } {
    const rows = this.db.prepare(`
      SELECT book_id, COUNT(*) AS requests, SUM(total_tokens) AS total_tokens,
        SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens,
        SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END) AS cost,
        SUM(CASE WHEN reported = 1 THEN 1 ELSE 0 END) AS reported,
        SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END) AS costed
      FROM ai_usage WHERE at >= ? GROUP BY book_id
    `).all(sinceMs) as {
      book_id: string | null
      requests: number
      total_tokens: number
      prompt_tokens: number
      completion_tokens: number
      cost: number
      reported: number
      costed: number
    }[]
    let requests = 0
    let promptTokens = 0
    let completionTokens = 0
    let totalTokens = 0
    let reportedCalls = 0
    let cost = 0
    let costedCalls = 0
    const books: { book_id: string; requests: number; total_tokens: number }[] = []
    for (const row of rows) {
      requests += row.requests
      promptTokens += row.prompt_tokens ?? 0
      completionTokens += row.completion_tokens ?? 0
      totalTokens += row.total_tokens ?? 0
      reportedCalls += row.reported ?? 0
      cost += row.cost ?? 0
      costedCalls += row.costed ?? 0
      if (row.book_id) {
        books.push({
          book_id: row.book_id,
          requests: row.requests,
          total_tokens: row.total_tokens ?? 0,
        })
      }
    }
    books.sort((a, b) => b.total_tokens - a.total_tokens)
    return {
      requests,
      reportedCalls,
      promptTokens,
      completionTokens,
      totalTokens,
      // null when NO provider reported a cost — "unknown" is not "$0"
      costUsd: costedCalls > 0 ? cost : null,
      books: books.slice(0, 20),
    }
  }

  listAnnotations(bookId: string): AnnotationRow[] {
    return this.db.prepare(
      'SELECT * FROM annotations WHERE book_id = ? ORDER BY created_at DESC')
      .all(bookId) as unknown as AnnotationRow[]
  }

  insertAnnotation(row: AnnotationRow) {
    this.db.prepare(`
      INSERT INTO annotations (id, book_id, cfi, kind, color, note, excerpt,
        style, global, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.book_id, row.cfi, row.kind, row.color, row.note,
      row.excerpt, row.style, row.global, row.created_at, row.updated_at)
  }

  getAnnotation(id: string): AnnotationRow | undefined {
    return this.db.prepare('SELECT * FROM annotations WHERE id = ?').get(id) as
      | AnnotationRow
      | undefined
  }

  updateAnnotation(id: string, patch: {
    kind?: string
    color?: string | null
    note?: string | null
    excerpt?: string | null
    cfi?: string
    style?: string | null
    global?: number
  }) {
    const sets: string[] = []
    const vals: (string | null | number)[] = []
    if (patch.kind !== undefined) { sets.push('kind = ?'); vals.push(patch.kind) }
    if (patch.color !== undefined) { sets.push('color = ?'); vals.push(patch.color) }
    if (patch.note !== undefined) { sets.push('note = ?'); vals.push(patch.note) }
    if (patch.excerpt !== undefined) { sets.push('excerpt = ?'); vals.push(patch.excerpt) }
    if (patch.cfi !== undefined) { sets.push('cfi = ?'); vals.push(patch.cfi) }
    if (patch.style !== undefined) { sets.push('style = ?'); vals.push(patch.style) }
    if (patch.global !== undefined) { sets.push('global = ?'); vals.push(patch.global) }
    if (!sets.length) return
    sets.push('updated_at = ?')
    vals.push(String(Date.now()))
    this.db.prepare(`UPDATE annotations SET ${sets.join(', ')} WHERE id = ?`)
      .run(...vals, id)
  }

  deleteAnnotation(id: string) {
    this.db.prepare('DELETE FROM annotations WHERE id = ?').run(id)
  }

  listBookmarks(bookId: string): BookmarkRow[] {
    return this.db.prepare(
      'SELECT * FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC')
      .all(bookId) as unknown as BookmarkRow[]
  }

  insertBookmark(row: BookmarkRow) {
    this.db.prepare(`
      INSERT INTO bookmarks (id, book_id, cfi, label, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.id, row.book_id, row.cfi, row.label, row.created_at)
  }

  deleteBookmark(id: string) {
    this.db.prepare('DELETE FROM bookmarks WHERE id = ?').run(id)
  }

  getBookmark(id: string): BookmarkRow | undefined {
    return this.db.prepare('SELECT * FROM bookmarks WHERE id = ?').get(id) as
      | BookmarkRow
      | undefined
  }

  listCollections(): (CollectionRow & { count: number })[] {
    return this.db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM book_collections bc WHERE bc.collection_id = c.id) AS count
      FROM collections c
      ORDER BY c.name COLLATE NOCASE
    `).all() as unknown as (CollectionRow & { count: number })[]
  }

  getCollection(id: string): CollectionRow | undefined {
    return this.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as
      | CollectionRow
      | undefined
  }

  getTag(id: string): TagRow | undefined {
    return this.db.prepare('SELECT * FROM tags WHERE id = ?').get(id) as
      | TagRow
      | undefined
  }

  insertCollection(row: CollectionRow) {
    this.db.prepare('INSERT INTO collections (id, name, created_at) VALUES (?, ?, ?)')
      .run(row.id, row.name, row.created_at)
  }

  renameCollection(id: string, name: string) {
    this.db.prepare('UPDATE collections SET name = ? WHERE id = ?').run(name, id)
  }

  deleteCollection(id: string) {
    this.db.prepare('DELETE FROM collections WHERE id = ?').run(id)
  }

  setCollectionBooks(collectionId: string, bookIds: string[]) {
    const del = this.db.prepare('DELETE FROM book_collections WHERE collection_id = ?')
    const ins = this.db.prepare(
      'INSERT OR IGNORE INTO book_collections (collection_id, book_id, added_at) VALUES (?, ?, ?)')
    this.db.exec('BEGIN')
    try {
      del.run(collectionId)
      for (const bookId of bookIds) ins.run(collectionId, bookId, Date.now())
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  addCollectionBook(collectionId: string, bookId: string) {
    this.db.prepare(
      'INSERT OR IGNORE INTO book_collections (collection_id, book_id, added_at) VALUES (?, ?, ?)')
      .run(collectionId, bookId, Date.now())
  }

  removeCollectionBook(collectionId: string, bookId: string) {
    this.db.prepare('DELETE FROM book_collections WHERE collection_id = ? AND book_id = ?')
      .run(collectionId, bookId)
  }

  listMemberships(): MembershipRow[] {
    return this.db.prepare(
      'SELECT collection_id, book_id FROM book_collections').all() as unknown as MembershipRow[]
  }

  listTags(): (TagRow & { count: number })[] {
    return this.db.prepare(`
      SELECT t.*,
        (SELECT COUNT(*) FROM book_tags bt WHERE bt.tag_id = t.id) AS count
      FROM tags t
      ORDER BY t.name COLLATE NOCASE
    `).all() as unknown as (TagRow & { count: number })[]
  }

  insertTag(row: TagRow) {
    this.db.prepare('INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)')
      .run(row.id, row.name, row.created_at)
  }

  deleteTag(id: string) {
    this.db.prepare('DELETE FROM tags WHERE id = ?').run(id)
  }

  setTagBooks(tagId: string, bookIds: string[]) {
    const del = this.db.prepare('DELETE FROM book_tags WHERE tag_id = ?')
    const ins = this.db.prepare(
      'INSERT OR IGNORE INTO book_tags (tag_id, book_id, added_at) VALUES (?, ?, ?)')
    this.db.exec('BEGIN')
    try {
      del.run(tagId)
      for (const bookId of bookIds) ins.run(tagId, bookId, Date.now())
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  addTagBook(tagId: string, bookId: string) {
    this.db.prepare(
      'INSERT OR IGNORE INTO book_tags (tag_id, book_id, added_at) VALUES (?, ?, ?)')
      .run(tagId, bookId, Date.now())
  }

  removeTagBook(tagId: string, bookId: string) {
    this.db.prepare('DELETE FROM book_tags WHERE tag_id = ? AND book_id = ?')
      .run(tagId, bookId)
  }

  listTagMemberships(): TagMembershipRow[] {
    return this.db.prepare(
      'SELECT tag_id, book_id FROM book_tags').all() as unknown as TagMembershipRow[]
  }

  listFonts(): FontRow[] {
    return this.db.prepare('SELECT * FROM fonts ORDER BY name COLLATE NOCASE')
      .all() as unknown as FontRow[]
  }

  getFont(id: string): FontRow | undefined {
    return this.db.prepare('SELECT * FROM fonts WHERE id = ?').get(id) as
      | FontRow
      | undefined
  }

  insertFont(row: FontRow) {
    this.db.prepare('INSERT INTO fonts (id, name, file, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.id, row.name, row.file, row.mime, row.size, row.created_at)
  }

  deleteFont(id: string) {
    this.db.prepare('DELETE FROM fonts WHERE id = ?').run(id)
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  setSetting(key: string, value: string) {
    this.db.prepare(`
      INSERT INTO app_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value)
  }

  createAiJob(row: AiJobRow) {
    this.db.prepare(`
      INSERT INTO ai_jobs (id, book_id, kind, status, status_text, current_section,
        allow_spoilers, done, failed, through_section, total_sections, created_count,
        retry_count, next_attempt_at, last_error_kind, result_json, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, row.book_id, row.kind, row.status, row.status_text, row.current_section,
      row.allow_spoilers, row.done, row.failed, row.through_section,
      row.total_sections ?? 0, row.created_count ?? 0, row.retry_count ?? 0,
      row.next_attempt_at ?? null, row.last_error_kind ?? null, row.result_json,
      row.error, row.created_at, row.updated_at,
    )
  }

  getAiJob(id: string): AiJobRow | undefined {
    return this.db.prepare('SELECT * FROM ai_jobs WHERE id = ?').get(id) as AiJobRow | undefined
  }

  getActiveAiJob(bookId: string): AiJobRow | undefined {
    return this.db.prepare(`
      SELECT * FROM ai_jobs
      WHERE book_id = ? AND status IN ('queued', 'running')
      ORDER BY updated_at DESC LIMIT 1
    `).get(bookId) as AiJobRow | undefined
  }

  listResumableAiJobs(): AiJobRow[] {
    return this.db.prepare(`
      SELECT * FROM ai_jobs
      WHERE status IN ('queued', 'running')
      ORDER BY updated_at ASC
    `).all() as unknown as AiJobRow[]
  }

  updateAiJob(id: string, patch: {
    status: AiJobRow['status']
    status_text: string
    done: number
    failed: number
    through_section: number
    total_sections: number
    created_count: number
    retry_count: number
    next_attempt_at: number | null
    last_error_kind: string | null
    result_json: string | null
    error: string | null
    updated_at: number
  }) {
    this.db.prepare(`
      UPDATE ai_jobs SET status = ?, status_text = ?, done = ?, failed = ?,
        through_section = ?, total_sections = ?, created_count = ?,
        retry_count = ?, next_attempt_at = ?, last_error_kind = ?,
        result_json = ?, error = ?, updated_at = ?
      WHERE id = ?
    `).run(
      patch.status, patch.status_text, patch.done, patch.failed, patch.through_section,
      patch.total_sections, patch.created_count,
      patch.retry_count, patch.next_attempt_at, patch.last_error_kind,
      patch.result_json, patch.error, patch.updated_at, id,
    )
  }

  deleteAiJob(id: string) {
    this.db.prepare('DELETE FROM ai_jobs WHERE id = ?').run(id)
  }

  listAiChats(bookId: string): AiChatRow[] {
    return this.db.prepare(`
      SELECT c.*,
        (SELECT m.content FROM ai_chat_messages m
          WHERE m.chat_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS preview,
        (SELECT COUNT(*) FROM ai_chat_messages m WHERE m.chat_id = c.id) AS count
      FROM ai_chats c WHERE c.book_id = ?
      ORDER BY c.updated_at DESC
    `).all(bookId) as unknown as AiChatRow[]
  }

  getAiChat(id: string): AiChatRow | undefined {
    return this.db.prepare('SELECT * FROM ai_chats WHERE id = ?').get(id) as
      | AiChatRow
      | undefined
  }

  createAiChat(row: AiChatRow) {
    this.db.prepare(
      'INSERT INTO ai_chats (id, book_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.book_id, row.title, row.created_at, row.updated_at)
  }

  /* ---------- saved prompt templates (AI lookup / translate) ---------- */

  listPrompts(kind: string): PromptRow[] {
    return this.db.prepare(
      'SELECT * FROM prompts WHERE kind = ? ORDER BY created_at ASC')
      .all(kind) as unknown as PromptRow[]
  }

  getPrompt(id: string): PromptRow | undefined {
    return this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(id) as
      | PromptRow
      | undefined
  }

  createPrompt(kind: string, name: string, template: string): PromptRow {
    const row = {
      id: crypto.randomUUID(),
      kind,
      name,
      template,
      created_at: Date.now(),
    }
    this.db.prepare(
      'INSERT INTO prompts (id, kind, name, template, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.kind, row.name, row.template, row.created_at)
    return row
  }

  updatePrompt(id: string, patch: { name?: string; template?: string }) {
    const cur = this.getPrompt(id)
    if (!cur) return undefined
    const name = patch.name?.trim() || cur.name
    const template = patch.template ?? cur.template
    this.db.prepare('UPDATE prompts SET name = ?, template = ? WHERE id = ?')
      .run(name, template, id)
    return { ...cur, name, template }
  }

  deletePrompt(id: string) {
    this.db.prepare('DELETE FROM prompts WHERE id = ?').run(id)
  }

  renameAiChat(id: string, title: string, updatedAt = Date.now()) {
    this.db.prepare('UPDATE ai_chats SET title = ?, updated_at = ? WHERE id = ?')
      .run(title, updatedAt, id)
  }

  touchAiChat(id: string, updatedAt = Date.now()) {
    this.db.prepare('UPDATE ai_chats SET updated_at = ? WHERE id = ?').run(updatedAt, id)
  }

  deleteAiChat(id: string) {
    this.db.prepare('DELETE FROM ai_chat_messages WHERE chat_id = ?').run(id)
    this.db.prepare('DELETE FROM ai_chats WHERE id = ?').run(id)
  }

  listAiChatMessages(chatId: string): AiChatMessageRow[] {
    return this.db.prepare(
      'SELECT * FROM ai_chat_messages WHERE chat_id = ? ORDER BY created_at ASC')
      .all(chatId) as unknown as AiChatMessageRow[]
  }

  insertAiChatMessage(row: AiChatMessageRow) {
    this.db.prepare(`
      INSERT INTO ai_chat_messages (id, chat_id, role, content, context, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(row.id, row.chat_id, row.role, row.content, row.context, row.created_at)
  }

  deleteAiChatMessage(id: string) {
    this.db.prepare('DELETE FROM ai_chat_messages WHERE id = ?').run(id)
  }

  /* ---------- ai book index (retrieval for the assistant) ---------- */

  getIndexMeta(bookId: string): { content_hash: string; chunk_count: number; total_chars: number; indexed_at: number; format_version: number } | undefined {
    return this.db.prepare(
      'SELECT content_hash, chunk_count, total_chars, indexed_at, format_version FROM ai_book_index WHERE book_id = ?')
      .get(bookId) as { content_hash: string; chunk_count: number; total_chars: number; indexed_at: number; format_version: number } | undefined
  }

  replaceBookChunks(bookId: string, contentHash: string, chunks: {
    section_index: number
    chapter: string
    chunk_index: number
    char_start: number
    char_end: number
    text: string
  }[], totalChars: number) {
    // replace the whole book's chunks atomically: FTS rows mirror ai_chunks
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM ai_chunks WHERE book_id = ?').run(bookId)
      this.db.prepare('DELETE FROM ai_chunks_fts WHERE book_id = ?').run(bookId)
      for (const k of [...SEARCH_CACHE.keys()]) if (k.startsWith(`${bookId}::`)) SEARCH_CACHE.delete(k)
      const insert = this.db.prepare(`
        INSERT INTO ai_chunks (book_id, section_index, chapter, chunk_index,
          char_start, char_end, text, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const insertFts = this.db.prepare(
        'INSERT INTO ai_chunks_fts (text, chunk_id, book_id) VALUES (?, ?, ?)')
      const now = Date.now()
      for (const c of chunks) {
        const r = insert.run(bookId, c.section_index, c.chapter, c.chunk_index,
          c.char_start, c.char_end, c.text, now)
        insertFts.run(c.text, Number(r.lastInsertRowid), bookId)
      }
      this.db.prepare(`
        INSERT INTO ai_book_index (book_id, content_hash, chunk_count, total_chars, indexed_at, format_version)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (book_id) DO UPDATE SET
          content_hash = excluded.content_hash, chunk_count = excluded.chunk_count,
          total_chars = excluded.total_chars, indexed_at = excluded.indexed_at,
          format_version = excluded.format_version
      `).run(bookId, contentHash, chunks.length, totalChars, now, AI_INDEX_FORMAT_VERSION)
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  clearBookChunks(bookId: string) {
    this.db.prepare('DELETE FROM ai_chunks WHERE book_id = ?').run(bookId)
    this.db.prepare('DELETE FROM ai_chunks_fts WHERE book_id = ?').run(bookId)
    this.db.prepare('DELETE FROM ai_book_index WHERE book_id = ?').run(bookId)
    for (const k of [...SEARCH_CACHE.keys()]) if (k.startsWith(`${bookId}::`)) SEARCH_CACHE.delete(k)
  }

  /** FTS5 search scoped to one book, bm25-ranked; min guard length avoids
   *  single-character token noise.
   *
   *  FTS5 is the fast path, not the only path: a tokenizer that cannot see
   *  the script (CJK text is one long token to unicode61), a word the reader
   *  misremembered, or a query the MATCH syntax rejects would all end in
   *  "nothing found" — so a plain substring scan backs it up. */
  searchBookChunks(bookId: string, query: string, limit = 12): {
    id: number
    section_index: number
    chapter: string
    char_start: number
    char_end: number
    text: string
    score: number
  }[] {
    const terms = query
      .replace(/["'`]/g, ' ')
      .split(/\s+/)
      .map(t => t.replace(/\*/g, '').trim())
      .filter(t => t.length > 1)
      .slice(0, 24)
    const ftsQuery = terms.map(t => `"${t}"`).join(' OR ')
    if (!ftsQuery) return []
    const key = `${bookId}::${ftsQuery}::${limit}`
    const cached = SEARCH_CACHE.get(key)
    if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL) {
      // LRU touch
      SEARCH_CACHE.delete(key)
      SEARCH_CACHE.set(key, cached)
      return cached.hits
    }
    let hits: { id: number; section_index: number; chapter: string; char_start: number; char_end: number; text: string; score: number }[] = []
    try {
      hits = this.db.prepare(`
        SELECT c.id, c.section_index, c.chapter, c.char_start, c.char_end, c.text,
          bm25(ai_chunks_fts) AS score
        FROM ai_chunks_fts f
        JOIN ai_chunks c ON c.id = f.chunk_id
        WHERE ai_chunks_fts MATCH ? AND c.book_id = ?
        ORDER BY score
        LIMIT ?
      `).all(ftsQuery, bookId, limit) as typeof hits
    } catch {
      // a MATCH the parser refuses must not take the search down
      hits = []
    }
    if (!hits.length) hits = this.likeSearchChunks(bookId, terms, limit)
    SEARCH_CACHE.set(key, { hits, ts: Date.now() })
    if (SEARCH_CACHE.size > SEARCH_CACHE_MAX) {
      const first = SEARCH_CACHE.keys().next().value
      if (first) SEARCH_CACHE.delete(first)
    }
    return hits
  }

  /** the slow path behind the FTS search: a plain substring scan, which
   *  finds what a tokenizer cannot (CJK, a name spelled differently, a
   *  phrase the reader typed loosely) */
  private likeSearchChunks(bookId: string, terms: string[], limit: number): {
    id: number
    section_index: number
    chapter: string
    char_start: number
    char_end: number
    text: string
    score: number
  }[] {
    const words = terms.filter(t => t.length > 1).slice(0, 4)
    if (!words.length) return []
    const where = words.map(() => 'c.text LIKE ?').join(' OR ')
    try {
      return this.db.prepare(`
        SELECT c.id, c.section_index, c.chapter, c.char_start, c.char_end, c.text,
          0 AS score
        FROM ai_chunks c
        WHERE c.book_id = ? AND (${where})
        ORDER BY c.section_index, c.char_start
        LIMIT ?
      `).all(bookId, ...words.map(w => `%${w}%`), limit) as {
        id: number
        section_index: number
        chapter: string
        char_start: number
        char_end: number
        text: string
        score: number
      }[]
    } catch {
      return []
    }
  }

  /** chunks near a position (same/adjacent sections around a char offset) —
   *  the "full picture" retrieval for an attached passage */
  getChunksAround(bookId: string, sectionIndex: number, charStart: number, before = 2, after = 4, limit = 10): {
    id: number
    section_index: number
    chapter: string
    chunk_index: number
    char_start: number
    char_end: number
    text: string
  }[] {
    return this.db.prepare(`
      SELECT id, section_index, chapter, chunk_index, char_start, char_end, text
      FROM ai_chunks
      WHERE book_id = ? AND (
        (section_index = ? AND char_end >= ?)
        OR (section_index = ? AND char_start <= ?)
        OR (section_index > ? AND section_index <= ?)
        OR (section_index < ? AND section_index >= ?)
      )
      ORDER BY ABS(section_index - ?) * 100000 + ABS(char_start - ?)
      LIMIT ?
    `).all(bookId,
      sectionIndex, charStart,
      sectionIndex, charStart,
      sectionIndex, sectionIndex + 1,
      sectionIndex, sectionIndex - 1,
      sectionIndex, charStart,
      limit) as { id: number; section_index: number; chapter: string; chunk_index: number; char_start: number; char_end: number; text: string }[]
  }

  getChunksForSections(bookId: string, fromSection: number, toSection: number): {
    section_index: number
    chapter: string
    char_start: number
    char_end: number
    text: string
  }[] {
    return this.db.prepare(`
      SELECT section_index, chapter, char_start, char_end, text
      FROM ai_chunks
      WHERE book_id = ? AND section_index >= ? AND section_index <= ?
      ORDER BY section_index, char_start
    `).all(bookId, fromSection, toSection) as { section_index: number; chapter: string; char_start: number; char_end: number; text: string }[]
  }

  getBookChunkStats(bookId: string): { sections: number; chunks: number } {
    const r = this.db.prepare(`
      SELECT COUNT(DISTINCT section_index) AS sections, COUNT(*) AS chunks
      FROM ai_chunks WHERE book_id = ?
    `).get(bookId) as { sections: number; chunks: number }
    return { sections: r?.sections ?? 0, chunks: r?.chunks ?? 0 }
  }

  /* ---------- book characters (AI cast tracker) ---------- */

  listBookCharacters(bookId: string, maxSection?: number): BookCharacterRow[] {
    const rows = this.db.prepare(`
      SELECT * FROM book_characters WHERE book_id = ?
      ORDER BY COALESCE(last_section, first_section, 0) DESC, name
    `).all(bookId) as unknown as BookCharacterRow[]
    if (maxSection == null) return rows
    // a character is known to the reader once their FIRST appearance is
    // behind them — later mentions don't hide them (but are capped in display)
    return rows.filter(c => (c.first_section ?? 0) <= maxSection)
  }

  getBookCharacter(id: string): BookCharacterRow | undefined {
    return this.db.prepare('SELECT * FROM book_characters WHERE id = ?')
      .get(id) as BookCharacterRow | undefined
  }

  findBookCharacterByNorm(bookId: string, norm: string): BookCharacterRow | undefined {
    return this.db.prepare(
      'SELECT * FROM book_characters WHERE book_id = ? AND norm = ?')
      .get(bookId, norm) as BookCharacterRow | undefined
  }

  listCharacterNames(bookId: string): { id: string; name: string; norm: string; aliases: string }[] {
    return this.db.prepare(
      'SELECT id, name, norm, aliases FROM book_characters WHERE book_id = ?')
      .all(bookId) as { id: string; name: string; norm: string; aliases: string }[]
  }

  insertBookCharacter(row: BookCharacterRow) {
    this.db.prepare(`
      INSERT INTO book_characters (id, book_id, name, norm, aliases, description,
        user_description, user_name, first_section, last_section, mention_count,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.book_id, row.name, row.norm, row.aliases, row.description,
      row.user_description ?? null, row.user_name ?? null, row.first_section ?? null,
      row.last_section ?? null, row.mention_count, row.created_at, row.updated_at)
  }

  updateBookCharacterExtraction(id: string, patch: {
    name?: string
    aliases?: string
    description?: string
    first_section?: number
    last_section?: number
    mention_count?: number
  }) {
    const sets: string[] = []
    const vals: (string | number)[] = []
    const push = (k: string, v: string | number) => { sets.push(`${k} = ?`); vals.push(v) }
    if (patch.name !== undefined) push('name', patch.name)
    if (patch.aliases !== undefined) push('aliases', patch.aliases)
    if (patch.description !== undefined) push('description', patch.description)
    if (patch.first_section !== undefined) push('first_section', patch.first_section)
    if (patch.last_section !== undefined) push('last_section', patch.last_section)
    if (patch.mention_count !== undefined) push('mention_count', patch.mention_count)
    if (!sets.length) return
    push('updated_at', Date.now())
    this.db.prepare(`UPDATE book_characters SET ${sets.join(', ')} WHERE id = ?`)
      .run(...vals, id)
  }

  updateUserCharacter(id: string, patch: {
    user_name?: string | null
    user_description?: string | null
    aliases?: string
  }) {
    const sets: string[] = []
    const vals: (string | null | number)[] = []
    const push = (k: string, v: string | null | number) => { sets.push(`${k} = ?`); vals.push(v) }
    if (patch.user_name !== undefined) push('user_name', patch.user_name)
    if (patch.user_description !== undefined) push('user_description', patch.user_description)
    if (patch.aliases !== undefined) push('aliases', patch.aliases)
    if (!sets.length) return
    push('updated_at', Date.now())
    this.db.prepare(`UPDATE book_characters SET ${sets.join(', ')} WHERE id = ?`)
      .run(...vals, id)
  }

  deleteBookCharacter(id: string) {
    this.db.prepare('DELETE FROM book_characters WHERE id = ?').run(id)
  }

  upsertCharacterAppearance(characterId: string, sectionIndex: number, mentions = 1) {
    this.db.prepare(`
      INSERT INTO character_appearances (character_id, section_index, mentions)
      VALUES (?, ?, ?)
      ON CONFLICT (character_id, section_index) DO UPDATE SET
        mentions = mentions + excluded.mentions
    `).run(characterId, sectionIndex, mentions)
  }

  listCharacterAppearances(characterId: string, maxSection?: number): { section_index: number; mentions: number }[] {
    const rows = this.db.prepare(`
      SELECT section_index, mentions FROM character_appearances
      WHERE character_id = ? ORDER BY section_index
    `).all(characterId) as { section_index: number; mentions: number }[]
    if (maxSection == null) return rows
    return rows.filter(r => r.section_index <= maxSection)
  }

  getCharacterMeta(bookId: string): {
    extracted_through: number
    content_hash: string
    profile_version: number
    updated_at: number
  } | undefined {
    return this.db.prepare('SELECT * FROM character_meta WHERE book_id = ?')
      .get(bookId) as {
        extracted_through: number
        content_hash: string
        profile_version: number
        updated_at: number
      } | undefined
  }

  setCharacterMeta(bookId: string, extractedThrough: number, contentHash: string, profileVersion: number) {
    this.db.prepare(`
      INSERT INTO character_meta (book_id, extracted_through, content_hash, profile_version, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (book_id) DO UPDATE SET
        extracted_through = excluded.extracted_through,
        content_hash = excluded.content_hash,
        profile_version = excluded.profile_version,
        updated_at = excluded.updated_at
    `).run(bookId, extractedThrough, contentHash, profileVersion, Date.now())
  }

  resetBookCharacterExtraction(bookId: string, contentHash: string, profileVersion: number) {
    this.db.exec('BEGIN')
    try {
      // An index rebuild changes the extraction cursor, not the reader's
      // saved cast. Re-extraction can update or extend these rows, but a
      // temporary index mismatch must never erase characters, appearances,
      // profiles, or user edits that the reader already made.
      this.db.prepare(`
        INSERT INTO character_meta (book_id, extracted_through, content_hash, profile_version, updated_at)
        VALUES (?, -1, ?, ?, ?)
        ON CONFLICT (book_id) DO UPDATE SET
          extracted_through = -1,
          content_hash = excluded.content_hash,
          profile_version = excluded.profile_version,
          updated_at = excluded.updated_at
      `).run(bookId, contentHash, profileVersion, Date.now())
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  saveCharacterProfile(row: CharacterProfileRow) {
    this.db.prepare(`
      INSERT INTO character_profiles (
        book_id, character_id, section_index, name, aliases, description,
        first_section, last_section, mention_count, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (character_id, section_index) DO UPDATE SET
        book_id = excluded.book_id,
        name = excluded.name,
        aliases = excluded.aliases,
        description = excluded.description,
        first_section = excluded.first_section,
        last_section = excluded.last_section,
        mention_count = excluded.mention_count,
        created_at = excluded.created_at
    `).run(
      row.book_id, row.character_id, row.section_index, row.name, row.aliases,
      row.description, row.first_section, row.last_section, row.mention_count, row.created_at,
    )
  }

  getCharacterProfileAtOrBefore(
    bookId: string,
    characterId: string,
    maxSection: number,
  ): CharacterProfileRow | undefined {
    return this.db.prepare(`
      SELECT * FROM character_profiles
      WHERE book_id = ? AND character_id = ? AND section_index <= ?
      ORDER BY section_index DESC LIMIT 1
    `).get(bookId, characterId, maxSection) as CharacterProfileRow | undefined
  }

  /* ---------- theatre mode (dialogue maps + voice casting) ---------- */

  getDialogueMap(bookId: string, sectionIndex: number): {
    segments: DialogueSegment[]
    status: 'ready' | 'empty'
    content_hash: string
  } | undefined {
    const row = this.db.prepare(
      'SELECT segments, status, content_hash FROM section_dialogues WHERE book_id = ? AND section_index = ?')
      .get(bookId, sectionIndex) as { segments: string; status: string; content_hash: string } | undefined
    if (!row) return undefined
    let segments: DialogueSegment[] = []
    try {
      const parsed = JSON.parse(row.segments) as unknown
      if (Array.isArray(parsed)) {
        segments = parsed.filter((s): s is DialogueSegment =>
          !!s && typeof s === 'object' && typeof (s as DialogueSegment).quote === 'string'
          && typeof (s as DialogueSegment).speaker === 'string')
      }
    } catch { /* corrupted row behaves as a missing map */ }
    return {
      segments,
      status: row.status === 'empty' ? 'empty' : 'ready',
      content_hash: row.content_hash,
    }
  }

  saveDialogueMap(bookId: string, sectionIndex: number, contentHash: string,
    segments: DialogueSegment[], status: 'ready' | 'empty') {
    this.db.prepare(`
      INSERT INTO section_dialogues (book_id, section_index, content_hash, segments, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (book_id, section_index) DO UPDATE SET
        content_hash = excluded.content_hash,
        segments = excluded.segments,
        status = excluded.status,
        created_at = excluded.created_at
    `).run(bookId, sectionIndex, contentHash, JSON.stringify(segments), status, Date.now())
  }

  getBookVoices(bookId: string): BookVoiceRow | undefined {
    return this.db.prepare('SELECT * FROM book_voices WHERE book_id = ?')
      .get(bookId) as BookVoiceRow | undefined
  }

  saveBookVoices(bookId: string, patch: {
    narratorVoice?: string | null
    voiceMap?: Record<string, { voice: string }>
    theatreEnabled?: boolean
  }) {
    const current = this.getBookVoices(bookId)
    const next = {
      narrator_voice: patch.narratorVoice !== undefined ? patch.narratorVoice : current?.narrator_voice ?? null,
      voice_map: patch.voiceMap !== undefined ? JSON.stringify(patch.voiceMap) : current?.voice_map ?? '{}',
      theatre_enabled: patch.theatreEnabled !== undefined ? (patch.theatreEnabled ? 1 : 0) : current?.theatre_enabled ?? 0,
    }
    this.db.prepare(`
      INSERT INTO book_voices (book_id, narrator_voice, voice_map, theatre_enabled, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (book_id) DO UPDATE SET
        narrator_voice = excluded.narrator_voice,
        voice_map = excluded.voice_map,
        theatre_enabled = excluded.theatre_enabled,
        updated_at = excluded.updated_at
    `).run(bookId, next.narrator_voice, next.voice_map, next.theatre_enabled, Date.now())
  }

  listBookNotes(bookId: string): BookNoteRow[] {
    return this.db.prepare(
      'SELECT * FROM book_notes WHERE book_id = ? ORDER BY updated_at DESC')
      .all(bookId) as unknown as BookNoteRow[]
  }

  getBookNote(id: string): BookNoteRow | undefined {
    return this.db.prepare('SELECT * FROM book_notes WHERE id = ?').get(id) as
      | BookNoteRow
      | undefined
  }

  insertBookNote(row: BookNoteRow) {
    this.db.prepare(`
      INSERT INTO book_notes (id, book_id, content, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.id, row.book_id, row.content, row.created_at, row.updated_at)
  }

  updateBookNote(id: string, content: string, updatedAt = Date.now()) {
    this.db.prepare('UPDATE book_notes SET content = ?, updated_at = ? WHERE id = ?')
      .run(content, updatedAt, id)
  }

  deleteBookNote(id: string) {
    this.db.prepare('DELETE FROM book_notes WHERE id = ?').run(id)
  }

  listProofreadRules(bookId?: string): ProofreadRuleRow[] {
    const bookRules = bookId
      ? this.db.prepare(
          'SELECT * FROM proofread_rules WHERE book_id = ? ORDER BY rule_order, created_at')
          .all(bookId) as unknown as ProofreadRuleRow[]
      : []
    const globalRules = this.db.prepare(
      'SELECT * FROM proofread_rules WHERE book_id IS NULL ORDER BY rule_order, created_at')
      .all() as unknown as ProofreadRuleRow[]
    return [...globalRules, ...bookRules]
  }

  getProofreadRule(id: string): ProofreadRuleRow | undefined {
    return this.db.prepare('SELECT * FROM proofread_rules WHERE id = ?').get(id) as
      | ProofreadRuleRow
      | undefined
  }

  insertProofreadRule(row: ProofreadRuleRow) {
    this.db.prepare(`
      INSERT INTO proofread_rules (id, book_id, pattern, replacement, case_sensitive,
        whole_word, is_regex, enabled, rule_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.book_id, row.pattern, row.replacement, row.case_sensitive,
      row.whole_word, row.is_regex, row.enabled, row.rule_order, row.created_at,
      row.updated_at)
  }

  updateProofreadRule(id: string, patch: {
    pattern?: string
    replacement?: string
    case_sensitive?: number
    whole_word?: number
    is_regex?: number
    enabled?: number
  }) {
    const sets: string[] = []
    const vals: (string | number)[] = []
    const push = (key: string, value: unknown) => {
      sets.push(`${key} = ?`)
      vals.push(value as string | number)
    }
    if (patch.pattern !== undefined) push('pattern', patch.pattern)
    if (patch.replacement !== undefined) push('replacement', patch.replacement)
    if (patch.case_sensitive !== undefined) push('case_sensitive', patch.case_sensitive)
    if (patch.whole_word !== undefined) push('whole_word', patch.whole_word)
    if (patch.is_regex !== undefined) push('is_regex', patch.is_regex)
    if (patch.enabled !== undefined) push('enabled', patch.enabled)
    if (!sets.length) return
    sets.push('updated_at = ?')
    vals.push(Date.now())
    this.db.prepare(`UPDATE proofread_rules SET ${sets.join(', ')} WHERE id = ?`)
      .run(...vals, id)
  }

  deleteProofreadRule(id: string) {
    this.db.prepare('DELETE FROM proofread_rules WHERE id = ?').run(id)
  }

  getSectionMood(bookId: string, sectionIndex: number, contentHash?: string, classifierKey?: string): SectionMoodRow | undefined {
    const row = this.db.prepare(
      'SELECT * FROM section_moods WHERE book_id = ? AND section_index = ?')
      .get(bookId, sectionIndex) as SectionMoodRow | undefined
    if (!row || contentHash == null || classifierKey == null) return row
    return row.content_hash === contentHash && row.classifier_key === classifierKey ? row : undefined
  }

  clearSectionMoods(bookId: string) {
    this.db.prepare('DELETE FROM section_moods WHERE book_id = ?').run(bookId)
  }

  clearMoodContexts(bookId: string) {
    this.db.prepare('DELETE FROM mood_contexts WHERE book_id = ?').run(bookId)
  }

  setSectionMood(row: SectionMoodRow) {
    this.db.prepare(`
      INSERT INTO section_moods (book_id, section_index, mood, intensity, source,
        content_hash, classifier_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(book_id, section_index) DO UPDATE SET
        mood = excluded.mood, intensity = excluded.intensity,
        source = excluded.source, content_hash = excluded.content_hash,
        classifier_key = excluded.classifier_key, created_at = excluded.created_at
    `).run(row.book_id, row.section_index, row.mood, row.intensity, row.source,
      row.content_hash, row.classifier_key, row.created_at)
  }

  getMoodContext(bookId: string, sectionIndex: number, contextHash: string, classifierKey: string): MoodContextRow | undefined {
    return this.db.prepare(`
      SELECT * FROM mood_contexts
      WHERE book_id = ? AND section_index = ? AND context_hash = ? AND classifier_key = ?
    `).get(bookId, sectionIndex, contextHash, classifierKey) as MoodContextRow | undefined
  }

  setMoodContext(row: MoodContextRow) {
    this.db.prepare(`
      INSERT INTO mood_contexts (
        book_id, section_index, context_hash, mood, intensity, source,
        classifier_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(book_id, section_index, context_hash, classifier_key) DO UPDATE SET
        mood = excluded.mood, intensity = excluded.intensity,
        source = excluded.source, created_at = excluded.created_at
    `).run(row.book_id, row.section_index, row.context_hash, row.mood,
      row.intensity, row.source, row.classifier_key, row.created_at)
  }
}

let instance: Db | null = null

export function initDb(dataDir: string): Db {
  if (!instance) instance = new Db(dataDir)
  return instance
}

export function getDb(): Db {
  if (!instance) throw new Error('Database not initialised')
  return instance
}

// close the live connection (checkpoints WAL); next initDb() reopens fresh.
// Used by restore so the DB file can be swapped under a running server.
export function closeDb() {
  if (instance) {
    try {
      instance.db.close()
    } catch { /* already closed */ }
    instance = null
  }
}

// daily rotating snapshot of the library DB: VACUUM INTO produces a
// consistent copy even while the live DB is open (WAL). Keeps the 7 most
// recent backups; restore by replacing data/zreader.db with a backup file
// while the server is stopped. Called explicitly (the full-VACUUM snapshot
// is too expensive to run on every boot — it stalls a multi-GB library).
export function backupDb(dataDir: string) {
  try {
    const backupsDir = path.join(dataDir, 'backups')
    mkdirSync(backupsDir, { recursive: true })
    const today = new Date().toISOString().slice(0, 10)
    const target = path.join(backupsDir, `zreader-${today}.db`)
    if (existsSync(target)) return
    const snap = new DatabaseSync(path.join(dataDir, 'zreader.db'), { readOnly: true })
    try {
      snap.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
    } finally {
      snap.close()
    }
    const backups = readdirSync(backupsDir)
      .filter(f => /^zreader-\d{4}-\d{2}-\d{2}\.db$/.test(f))
      .sort()
    for (const old of backups.slice(0, -7)) {
      rmSync(path.join(backupsDir, old), { force: true })
    }
    console.log(`[db] snapshot saved: backups/${path.basename(target)}`)
  } catch (err) {
    console.warn('[db] backup failed', err instanceof Error ? err.message : err)
  }
}
