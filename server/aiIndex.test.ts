import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { estimateSectionChar, retrievePassages } from './aiIndex.ts'

afterEach(() => closeDb())

describe('AI retrieval position', () => {
  it('centres retrieval on the live section fraction instead of section start', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-position-'))
    try {
      initDb(dataDir)
      getDb().replaceBookChunks('book-1', 'hash', [0, 1, 2].map(index => ({
        section_index: 0,
        chapter: 'Chapter 1',
        chunk_index: index,
        char_start: index * 400,
        char_end: index * 400 + 400,
        text: `A sufficiently long passage ${index} with enough words to be searchable and useful to the assistant.`,
      })), 1200)

      expect(estimateSectionChar('book-1', 0, 0.75)).toBe(900)
      const passages = retrievePassages('book-1', '', {
        currentSection: 0,
        attachSection: 0,
        attachFraction: 0.75,
        spoilerFree: true,
      })
      expect(passages[0]?.char_start).toBe(800)
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
