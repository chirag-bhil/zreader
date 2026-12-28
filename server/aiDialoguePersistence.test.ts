import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as aiModule from './ai.ts'
import { extractDialogueSection } from './aiDialogue.ts'
import { closeDb, getDb, initDb } from './db.ts'

afterEach(() => {
  vi.restoreAllMocks()
  closeDb()
})

describe('dialogue extraction persistence', () => {
  it('retries malformed output instead of caching it as an empty chapter', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-dialogue-persist-'))
    const db = initDb(dataDir)
    const bookId = 'book-dialogue-test'
    const now = Date.now()
    db.insertBook({
      id: bookId,
      title: 'Dialogue Test',
      author: '',
      file: 'files/test.epub',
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
      page_count: 1,
      favorite: 0,
      status: null,
      meta_parsed: 1,
      progress_cfi: null,
      progress_fraction: null,
      created_at: now,
      updated_at: now,
    })
    db.replaceBookChunks(bookId, 'content-hash', [{
      section_index: 0,
      chapter: 'Chapter 1',
      chunk_index: 0,
      char_start: 0,
      char_end: 100,
      text: 'A long enough chapter passage where Mira says a greeting to the ferryman before leaving.',
    }], 82)
    db.setSetting('ai', JSON.stringify({
      provider: 'openai',
      baseUrl: 'https://provider.test/v1',
      model: 'model-1',
      apiKey: 'test-key',
      promptId: 'context',
      promptCustom: '',
      translatePromptId: 'natural',
      translatePromptCustom: '',
      chatPromptCustom: '',
      summaryPromptCustom: '',
      webSearch: 'off',
      taskModels: {},
    }))
    const provider = vi.spyOn(aiModule, 'callProviderWithRetry')
      .mockResolvedValueOnce('the provider returned prose instead of JSON')
      .mockResolvedValueOnce('{"dialogues":[]}')

    try {
      const malformed = await extractDialogueSection(bookId, 0)
      expect(malformed).toMatchObject({ status: 'error', segments: [] })
      expect(db.getDialogueMap(bookId, 0)).toBeUndefined()

      const validEmpty = await extractDialogueSection(bookId, 0)
      expect(validEmpty).toEqual({ status: 'empty', segments: [], error: null })
      expect(db.getDialogueMap(bookId, 0)).toMatchObject({ status: 'empty', segments: [] })
      expect(provider).toHaveBeenCalledTimes(2)
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
