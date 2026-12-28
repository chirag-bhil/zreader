import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as aiModule from './ai.ts'
import { castForSection, extractCharacters, persistCast, publicCharacter, type CharacterEntry } from './aiCharacters.ts'
import { closeDb, getDb, initDb } from './db.ts'
import type { BookCharacterRow } from './db.ts'

afterEach(() => {
  vi.restoreAllMocks()
  closeDb()
})

const character = (over: Partial<CharacterEntry> & Pick<CharacterEntry, 'id' | 'name' | 'norm'>): CharacterEntry => ({
  aliases: [],
  description: '',
  first_section: 0,
  last_section: 0,
  mention_count: 1,
  isUserOverridden: false,
  ...over,
})

describe('persistCast appearance accounting', () => {
  it('records appearances only for characters mentioned in the current section', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-persist-'))
    const db = initDb(dataDir)
    const bookId = 'book-cast-test'
    const now = Date.now()
    const rows: BookCharacterRow[] = [
      {
        id: 'id-siddhartha', book_id: bookId, name: 'Siddhartha', norm: 'siddhartha',
        aliases: '[]', description: 'The seeker.', user_description: null, user_name: null,
        first_section: 0, last_section: null, mention_count: 0, created_at: now, updated_at: now,
      },
      {
        id: 'id-govinda', book_id: bookId, name: 'Govinda', norm: 'govinda',
        aliases: '[]', description: 'His friend.', user_description: null, user_name: null,
        first_section: 0, last_section: 0, mention_count: 1, created_at: now, updated_at: now,
      },
    ]
    for (const row of rows) db.insertBookCharacter(row)

    try {
      const cast = [
        character({ id: 'id-siddhartha', name: 'Siddhartha', norm: 'siddhartha', last_section: null, mention_count: 0 }),
        character({ id: 'id-govinda', name: 'Govinda', norm: 'govinda', last_section: 1, mention_count: 2 }),
      ]
      persistCast(bookId, cast, 1, new Set(['id-govinda']))

      expect(db.listCharacterAppearances('id-siddhartha')).toEqual([])
      expect(db.listCharacterAppearances('id-govinda')).toEqual([
        { section_index: 1, mentions: 1 },
      ])
      expect(db.getBookCharacter('id-siddhartha')?.last_section).toBeNull()
      expect(db.getBookCharacter('id-govinda')?.last_section).toBe(1)
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('does not advance the extraction cursor for malformed model output', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-invalid-'))
    const db = initDb(dataDir)
    const bookId = 'book-invalid-extraction'
    const now = Date.now()
    db.insertBook({
      id: bookId,
      title: 'Cast Test',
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
      text: 'A long enough chapter passage containing Mira and the old lighthouse keeper together.',
    }], 75)
    db.setCharacterMeta(bookId, -1, 'content-hash', 0)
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
    vi.spyOn(aiModule, 'callProviderWithRetry').mockResolvedValue('the model returned prose instead of JSON')

    try {
      const result = await extractCharacters(bookId, 0, false)
      expect(result).toMatchObject({
        extractedSections: 0,
        throughSection: -1,
        failedSections: 1,
        error: 'invalid-response',
        diagnostic: { code: 'invalid-response', section: 0 },
      })
      expect(db.getCharacterMeta(bookId)?.extracted_through).toBe(-1)
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('keeps the saved cast when the indexed content hash changes', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-invalidate-'))
    const db = initDb(dataDir)
    const bookId = 'book-stale-cast'
    const now = Date.now()
    db.insertBook({
      id: bookId,
      title: 'Stale Cast',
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
    db.insertBookCharacter({
      id: 'id-mira', book_id: bookId, name: 'Mira', norm: 'mira', aliases: '[]',
      description: 'Future AI description', user_description: 'User-edited description',
      user_name: 'Mira edited', first_section: 5, last_section: 5, mention_count: 9,
      created_at: now, updated_at: now,
    })
    db.insertBookCharacter({
      id: 'id-stale', book_id: bookId, name: 'Stale Person', norm: 'stale person', aliases: '[]',
      description: 'Removed from the revised book.', user_description: null, user_name: null,
      first_section: 4, last_section: 5, mention_count: 2, created_at: now, updated_at: now,
    })
    db.upsertCharacterAppearance('id-mira', 5, 1)
    db.setCharacterMeta(bookId, 5, 'old-content-hash', 0)
    db.replaceBookChunks(bookId, 'new-content-hash', [{
      section_index: 0,
      chapter: 'Chapter 1',
      chunk_index: 0,
      char_start: 0,
      char_end: 100,
      text: 'A long enough revised chapter passage where Mira returns to the quiet harbor.',
    }], 68)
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
    vi.spyOn(aiModule, 'callProviderWithRetry').mockResolvedValue(JSON.stringify({
      characters: [{ name: 'Mira', aliases: [], description: 'Current AI description', mentioned: true }],
    }))

    try {
      const result = await extractCharacters(bookId, 0, false)
      expect(result).toMatchObject({ throughSection: 0, created: 0, updated: 1 })
      expect(db.getBookCharacter('id-stale')).toMatchObject({
        name: 'Stale Person',
        description: 'Removed from the revised book.',
      })
      const row = db.getBookCharacter('id-mira')
      expect(row).toMatchObject({
        id: 'id-mira',
        user_name: 'Mira edited',
        user_description: 'User-edited description',
        description: 'Future AI description',
        first_section: 0,
        last_section: 5,
        mention_count: 10,
      })
      expect(db.listCharacterAppearances('id-mira')).toEqual([
        { section_index: 0, mentions: 1 },
        { section_index: 5, mentions: 1 },
      ])
      expect(db.getCharacterProfileAtOrBefore(bookId, 'id-mira', 0)).toMatchObject({
        name: 'Mira edited',
        description: 'User-edited description',
        last_section: 0,
        mention_count: 1,
      })
      expect(db.getCharacterMeta(bookId)).toMatchObject({
        extracted_through: 0,
        content_hash: 'new-content-hash',
      })
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('serves spoiler-free character data from the latest safe snapshot', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-snapshot-'))
    const db = initDb(dataDir)
    const bookId = 'book-snapshot-test'
    const now = Date.now()
    const row: BookCharacterRow = {
      id: 'id-mira', book_id: bookId, name: 'Mira', norm: 'mira',
      aliases: '["Future epithet"]', description: 'Future description',
      user_description: null, user_name: null, first_section: 0, last_section: 5,
      mention_count: 10, created_at: now, updated_at: now,
    }
    db.insertBookCharacter(row)
    db.upsertCharacterAppearance(row.id, 5, 4)
    db.saveCharacterProfile({
      book_id: bookId,
      character_id: row.id,
      section_index: 0,
      name: 'Mira',
      aliases: '["Mira the listener"]',
      description: 'Mira is known by this point in the story.',
      first_section: 0,
      last_section: 0,
      mention_count: 1,
      created_at: now,
    })

    try {
      expect(publicCharacter(row, 0)).toMatchObject({
        name: 'Mira',
        aliases: ['Mira the listener'],
        description: 'Mira is known by this point in the story.',
        firstSection: 0,
        lastSection: 0,
        mentionCount: 1,
        appearances: [],
      })
      expect(publicCharacter(row)).toMatchObject({
        aliases: ['Future epithet'],
        description: 'Future description',
        lastSection: 5,
        mentionCount: 10,
        appearances: [{ section_index: 5, mentions: 4 }],
      })
      expect(castForSection(bookId, 0)[0]).toMatchObject({
        name: 'Mira',
        aliases: ['Mira the listener'],
      })
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
