import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeTool } from './aiChat.ts'
import { closeDb, getDb, initDb } from './db.ts'

afterEach(() => closeDb())

describe('AI character spoiler boundary', () => {
  it('uses position-safe profile data for get_character unless spoilers are enabled', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-character-spoilers-'))
    const db = initDb(dataDir)
    const bookId = 'book-character-spoilers'
    const now = Date.now()
    db.insertBookCharacter({
      id: 'id-mira', book_id: bookId, name: 'Mira', norm: 'mira',
      aliases: '["Future epithet"]', description: 'Future description',
      user_description: null, user_name: null, first_section: 0, last_section: 5,
      mention_count: 10, created_at: now, updated_at: now,
    })
    db.upsertCharacterAppearance('id-mira', 5, 4)
    db.saveCharacterProfile({
      book_id: bookId,
      character_id: 'id-mira',
      section_index: 0,
      name: 'Mira',
      aliases: '["Mira the listener"]',
      description: 'Safe description so far.',
      first_section: 0,
      last_section: 0,
      mention_count: 1,
      created_at: now,
    })

    try {
      const safe = await executeTool(
        bookId,
        'Test Book',
        'get_character',
        { name: 'Mira' },
        0,
        false,
        null,
      )
      expect(safe.content).toContain('Mira the listener')
      expect(safe.content).toContain('Safe description so far.')
      expect(safe.content).not.toContain('Future epithet')
      expect(safe.content).not.toContain('Future description')
      expect(safe.content).not.toContain('section 6')

      const spoilers = await executeTool(
        bookId,
        'Test Book',
        'get_character',
        { name: 'Mira' },
        0,
        true,
        null,
      )
      expect(spoilers.content).toContain('Future epithet')
      expect(spoilers.content).toContain('Future description')
      expect(spoilers.content).toContain('sections: 6')
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
