import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { estimateExtractionCost, pendingExtractionSections } from './aiCharacters.ts'
import { averageLatencyMs, clearAiCalls, recordAiCall } from './aiDiagnostics.ts'

/* On a free tier with twenty requests a day, "extract the cast" is 40
 * requests. The reader is told what it will cost BEFORE it starts.
 */

afterEach(() => {
  clearAiCalls()
  closeDb()
})

describe('the cost of a cast extraction', () => {
  it('counts one request per chapter', () => {
    expect(estimateExtractionCost(40, null).requests).toBe(40)
    expect(estimateExtractionCost(1, null).requests).toBe(1)
    expect(estimateExtractionCost(0, null).requests).toBe(0)
  })

  it('uses the measured latency, not a guess', () => {
    expect(estimateExtractionCost(40, null).minutes).toBeNull()
    // 30 requests at 10 seconds each = 5 minutes
    expect(estimateExtractionCost(30, 10_000).minutes).toBe(5)
    expect(estimateExtractionCost(30, 10_000).note).toContain('30 requests')
    expect(estimateExtractionCost(30, 10_000).note).toContain('5 min')
  })

  it('averages the latency this server has actually measured', () => {
    clearAiCalls()
    expect(averageLatencyMs('characters')).toBeNull()
    recordAiCall({ at: 1, kind: 'characters', provider: 'p', model: 'm', latencyMs: 1000, ok: true })
    recordAiCall({ at: 2, kind: 'characters', provider: 'p', model: 'm', latencyMs: 3000, ok: true })
    recordAiCall({ at: 3, kind: 'chat', provider: 'p', model: 'm', latencyMs: 9000, ok: true })
    expect(averageLatencyMs('characters')).toBe(2000)
    expect(averageLatencyMs('chat')).toBe(9000)
  })
})

describe('how much is left to extract', () => {
  it('counts the chapters the reader has not reached yet', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-estimate-'))
    try {
      initDb(dataDir)
      getDb().replaceBookChunks('book-1', 'hash', [0, 1, 2, 3, 4].map(index => ({
        section_index: index,
        chapter: `Chapter ${index + 1}`,
        chunk_index: 0,
        char_start: 0,
        char_end: 100,
        text: 'A sufficiently long passage with words in it so the chunk is kept.',
      })), 500)

      // the reader is at chapter 3 (index 2) and nothing is extracted yet
      expect(pendingExtractionSections('book-1', 2, false)).toBe(3)
      // with spoilers allowed the whole book is in scope
      expect(pendingExtractionSections('book-1', 2, true)).toBe(5)
      // a book that is not indexed has nothing pending
      expect(pendingExtractionSections('book-x', 2, true)).toBe(0)
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
