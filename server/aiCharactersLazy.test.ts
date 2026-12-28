import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeTool } from './aiChat.ts'
import { ensureCastForFinishedChapter, publicCharacter } from './aiCharacters.ts'
import { closeDb, initDb } from './db.ts'

afterEach(() => closeDb())

describe('cast answers without a provider', () => {
  it('answers get_character from the cast table with no provider configured', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-zero-token-'))
    const db = initDb(dataDir)
    const bookId = 'book-zero-token'
    const now = Date.now()
    db.insertBookCharacter({
      id: 'id-kalle', book_id: bookId, name: 'Kalle Blomkvist', norm: 'kalle blomkvist',
      aliases: '[]', description: 'A boy detective.', user_description: null, user_name: null,
      first_section: 0, last_section: 0, mention_count: 1, created_at: now, updated_at: now,
    })
    db.upsertCharacterAppearance('id-kalle', 0, 1)

    try {
      const answer = await executeTool(
        bookId,
        'Test Book',
        'get_character',
        { name: 'Kalle' },
        0,
        false,
        null,
      )
      expect(answer.content).toContain('Cast entry — Kalle Blomkvist')
      expect(answer.content).toContain('First seen: section 1.')
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('never names a character whose first appearance is ahead of the reader', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-spoiler-'))
    const db = initDb(dataDir)
    const bookId = 'book-spoiler-gate'
    const now = Date.now()
    db.insertBookCharacter({
      id: 'id-rudolf', book_id: bookId, name: 'Rudolf Blomkvist', norm: 'rudolf blomkvist',
      aliases: '[]', description: 'The secret half-brother.', user_description: null, user_name: null,
      first_section: 30, last_section: 30, mention_count: 1, created_at: now, updated_at: now,
    })
    db.replaceBookChunks(bookId, 'hash', [{
      section_index: 0,
      chapter: 'Chapter 1',
      chunk_index: 0,
      char_start: 0,
      char_end: 90,
      text: 'Kalle walked home through the rain and thought about the summer.',
    }], 90)

    try {
      const cast = await executeTool(
        bookId,
        'Test Book',
        'get_character',
        { name: 'Blomkvist' },
        12,
        false,
        null,
      )
      expect(cast.content).not.toContain('Rudolf')
      expect(cast.content).not.toContain('secret half-brother')
      expect(cast.content).toContain('No cast entry')

      const lookup = await executeTool(
        bookId,
        'Test Book',
        'lookup_character',
        { name: 'Blomkvist' },
        12,
        false,
        null,
      )
      expect(lookup.content).not.toContain('Rudolf')
      expect(lookup.content).not.toContain('secret half-brother')
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('returns the public shape the panel expects — aliases are an array, not a JSON string', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-public-shape-'))
    const db = initDb(dataDir)
    const bookId = 'book-public-shape'
    const now = Date.now()
    db.insertBook({
      id: bookId, title: 'Cast Test', author: '', file: 'files/test.epub',
      file_mime: 'application/epub+zip', cover: null, cover_mime: null, size: 1,
      publisher: null, language: 'en', published_date: null, description: null,
      series: null, series_index: null, page_count: 1, favorite: 0, status: null,
      meta_parsed: 1, progress_cfi: null, progress_fraction: null,
      created_at: now, updated_at: now,
    })
    db.insertBookCharacter({
      id: 'id-kalle', book_id: bookId, name: 'Kalle Blomkvist', norm: 'kalle blomkvist',
      aliases: '["kalle"]', description: 'A boy detective.', user_description: null, user_name: null,
      first_section: 0, last_section: 0, mention_count: 1, created_at: now, updated_at: now,
    })
    db.upsertCharacterAppearance('id-kalle', 0, 1)
    db.saveCharacterProfile({
      book_id: bookId, character_id: 'id-kalle', section_index: 0, name: 'Kalle Blomkvist',
      aliases: '["kalle"]', description: 'A boy detective.',
      first_section: 0, last_section: 0, mention_count: 1, created_at: now,
    })

    try {
      const row = db.getBookCharacter('id-kalle')!
      const character = publicCharacter(row, 0)
      expect(Array.isArray(character.aliases)).toBe(true)
      expect(character.aliases).toEqual(['kalle'])
      expect(character.name).toBe('Kalle Blomkvist')
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('does not extract anything before the reader has finished a chapter', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-lazy-start-'))
    initDb(dataDir)
    try {
      await expect(ensureCastForFinishedChapter('book-at-start', 0, false)).resolves.toBe(false)
      await expect(ensureCastForFinishedChapter('book-at-start', 0, true)).resolves.toBe(false)
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
