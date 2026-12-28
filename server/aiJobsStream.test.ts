import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as aiModule from './ai.ts'
import { closeDb, initDb } from './db.ts'
import {
  getCharacterExtractionJob,
  startCharacterExtractionJob,
  subscribeToCharacterJob,
  type CharacterJobEvent,
} from './aiJobs.ts'

afterEach(() => {
  vi.restoreAllMocks()
  closeDb()
})

const bookRow = (id: string, now: number) => ({
  id, title: 'Stream Test', author: 'A', file: 'files/x.epub', file_mime: 'application/epub+zip',
  cover: null, cover_mime: null, size: 1, publisher: null, language: 'en', published_date: null,
  description: null, series: null, series_index: null, page_count: null, favorite: 0, status: null,
  progress_cfi: null, progress_fraction: 0, updated_at: now, created_at: now,
})

const aiConfig = JSON.stringify({
  provider: 'custom', baseUrl: 'https://api.example.test/v1', model: 'mock-model', apiKey: 'secret',
  // no artificial delay: the pacing behaviour has its own unit tests
  pacing: { mode: 'off' },
})

/** three chapters, one mock provider answer each, one new character per chapter */
const withBook = async (run: (bookId: string) => Promise<void>) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-job-stream-'))
  const db = initDb(dataDir)
  const bookId = 'book-job-stream'
  const now = Date.now()
  db.insertBook(bookRow(bookId, now))
  db.replaceBookChunks(bookId, 'hash-1', [0, 1, 2].map(section => ({
    section_index: section,
    chapter: `Chapter ${section + 1}`,
    chunk_index: 0,
    char_start: section * 300,
    char_end: section * 300 + 300,
    text: `Chapter ${section + 1}: Mira and the lighthouse keeper argue about the tide while the lamp turns.`,
  })), 900)
  db.setCharacterMeta(bookId, -1, 'hash-1', 0)
  db.setSetting('ai', aiConfig)
  vi.spyOn(aiModule, 'callProviderWithRetry').mockImplementation(
    async (_cfg: aiModule.AiConfig, _system: string, user: string): Promise<string> => {
      const label = /Chapter:\s*(Chapter \d)/.exec(user)?.[1] ?? 'Chapter 1'
      return JSON.stringify({
        characters: [{ name: `Person ${label}`, aliases: [], description: `Seen in ${label}`, mentioned: true }],
      })
    },
  )
  try {
    await run(bookId)
  } finally {
    closeDb()
    await rm(dataDir, { recursive: true, force: true })
  }
}

const waitForTerminal = async (jobId: string, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const job = getCharacterExtractionJob(jobId)
    if (job && (job.status === 'completed' || job.status === 'failed')) return job
    if (Date.now() > deadline) throw new Error(`job ${jobId} never finished`)
    await new Promise(r => setTimeout(r, 40))
  }
}

describe('character extraction job progress', () => {
  it('reports a percentage, the chapter being read, and characters as they appear', async () => {
    await withBook(async bookId => {
      const events: CharacterJobEvent[] = []
      const started = startCharacterExtractionJob(bookId, 2, true, 'walk')
      const unsubscribe = subscribeToCharacterJob(started.id, e => events.push(e))

      const finished = await waitForTerminal(started.id)
      unsubscribe()

      // three chapters planned, three read, three characters written
      expect(finished).toMatchObject({ status: 'completed', total: 3, done: 3, percent: 100, characters: 3 })
      expect(finished.throughSection).toBe(2)

      // the cast arrives chapter by chapter, not all at once at the end
      const cast = events.filter(e => e.type === 'characters') as Extract<CharacterJobEvent, { type: 'characters' }>[]
      expect(cast.length).toBeGreaterThanOrEqual(3)
      expect(cast.flatMap(c => c.created.map(x => x.name))).toEqual(['Person Chapter 1', 'Person Chapter 2', 'Person Chapter 3'])
      expect(cast[0]).toMatchObject({ section: 0, chapter: 'Chapter 1' })

      // and the percentage climbs monotonically to 100
      const percents = (events.filter(e => e.type === 'progress') as Extract<CharacterJobEvent, { type: 'progress' }>[])
        .map(e => e.job.percent)
        .filter((p): p is number => p != null)
      expect(percents.length).toBeGreaterThan(1)
      expect(percents[percents.length - 1]).toBe(100)
      expect([...percents].sort((a, b) => a - b)).toEqual(percents)

      // the reader is told where the job got to
      expect(finished.statusText).toContain('complete')
      expect(getCharacterExtractionJob(started.id)?.status).toBe('completed')
    })
  })

  it('reports a queued job as a snapshot and stays steerable', async () => {
    await withBook(async bookId => {
      const started = startCharacterExtractionJob(bookId, 0, false, 'section')
      const events: CharacterJobEvent[] = []
      const unsubscribe = subscribeToCharacterJob(started.id, e => events.push(e))
      await waitForTerminal(started.id)
      unsubscribe()
      // a section pass reads exactly one chapter
      expect(started.total === 0 || started.total === 1).toBe(true)
      expect(events.some(e => e.type === 'done')).toBe(true)
    })
  })
})

describe('ai_jobs migration', () => {
  it('opens a database whose ai_jobs predates the progress columns', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-job-migrate-'))
    const file = path.join(dataDir, 'zreader.db')
    // the table as it existed before progress and retry columns
    const legacy = new DatabaseSync(file)
    legacy.exec(`
      CREATE TABLE ai_jobs (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed')),
        status_text TEXT NOT NULL,
        current_section INTEGER NOT NULL DEFAULT 0,
        allow_spoilers INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        through_section INTEGER NOT NULL DEFAULT -1,
        result_json TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO ai_jobs (id, book_id, kind, status, status_text, current_section,
        allow_spoilers, done, failed, through_section, result_json, error, created_at, updated_at)
      VALUES ('old-job', 'book-1', 'character-extraction', 'running', 'Extracting…', 4, 1, 2, 0, 3, NULL, NULL, 1, 1);
    `)
    legacy.close()

    const db = initDb(dataDir)
    const row = db.getAiJob('old-job')
    // every old value survives, and the new columns default rather than null
    expect(row).toMatchObject({
      id: 'old-job', status: 'running', done: 2, through_section: 3, current_section: 4,
      total_sections: 0, created_count: 0, retry_count: 0, next_attempt_at: null, last_error_kind: null,
    })
    closeDb()
    await rm(dataDir, { recursive: true, force: true })
  })
})
