import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { readUsage } from './aiUsage.ts'
import { callProvider, type AiConfig } from './ai.ts'

/* "What did the AI cost me?" — the only honest answer is the provider's own
 * usage block. A provider that reports nothing must read as "not reported",
 * never as zero.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  closeDb()
})

const config = (): AiConfig => ({
  provider: 'custom',
  baseUrl: 'https://gateway.test/v1',
  model: 'mock/model',
  apiKey: 'k',
  promptId: 'context',
  promptCustom: '',
  translatePromptId: 'natural',
  translatePromptCustom: '',
  chatPromptCustom: '',
  summaryPromptCustom: '',
  webSearch: 'off',
  taskModels: {},
})

describe('reading a provider\'s usage', () => {
  it('reads the OpenAI shape', () => {
    const usage = readUsage({ usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 } })
    expect(usage).toMatchObject({ promptTokens: 120, completionTokens: 45, totalTokens: 165 })
  })

  it('reads the Anthropic shape', () => {
    const usage = readUsage({ usage: { input_tokens: 200, output_tokens: 30 } })
    expect(usage).toMatchObject({ promptTokens: 200, completionTokens: 30, totalTokens: 230 })
  })

  it('reads the Gemini shape', () => {
    const usage = readUsage({ usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 12, totalTokenCount: 102 } })
    expect(usage).toMatchObject({ promptTokens: 90, completionTokens: 12, totalTokens: 102 })
  })

  it('reads the Ollama shape', () => {
    const usage = readUsage({ prompt_eval_count: 70, eval_count: 21 })
    expect(usage).toMatchObject({ promptTokens: 70, completionTokens: 21, totalTokens: 91 })
  })

  it('reads the cost when a provider knows it', () => {
    const usage = readUsage({ usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.00042 } })
    expect(usage?.costUsd).toBeCloseTo(0.00042)
  })

  it('says "not reported" rather than zero', () => {
    expect(readUsage({ choices: [] })).toBeNull()
    expect(readUsage({})).toBeNull()
    expect(readUsage(null)).toBeNull()
  })
})

describe('the usage log', () => {
  it('records what the provider reported', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-'))
    try {
      initDb(dataDir)
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }), { status: 200 })))

      await callProvider(config(), 'system', 'user', { kind: 'chat', bookId: 'book-1' })
      const rollup = getDb().aiUsageRollup()
      expect(rollup.requests).toBe(1)
      expect(rollup.reportedCalls).toBe(1)
      expect(rollup.totalTokens).toBe(120)
      expect(rollup.books[0]).toMatchObject({ book_id: 'book-1', requests: 1 })
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('records the request even when the provider says nothing', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-none-'))
    try {
      initDb(dataDir)
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
      }), { status: 200 })))

      await callProvider(config(), 'system', 'user', { kind: 'chat' })
      const rollup = getDb().aiUsageRollup()
      expect(rollup.requests).toBe(1)
      expect(rollup.reportedCalls).toBe(0)
      // and the cost stays unknown rather than becoming $0
      expect(rollup.costUsd).toBeNull()
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('opens a database that predates the usage table', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-migrate-'))
    const file = path.join(dataDir, 'zreader.db')
    const { DatabaseSync } = await import('node:sqlite')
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

    const db = initDb(dataDir)
    // the table appears, empty, and the old book is untouched
    expect(db.aiUsageRollup().requests).toBe(0)
    expect(db.getBook('old-book')?.title).toBe('An old book')
    closeDb()
    await rm(dataDir, { recursive: true, force: true })
  })
})
