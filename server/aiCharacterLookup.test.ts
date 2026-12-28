import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { buildCharacterLookupPrompt, lookupCharacterOnDemand, parseCharacterLookup } from './aiCharacters.ts'

/* The reported gap: the chat could not answer "who is X?" unless the reader
 * had first paid for a cast walk over every chapter. Now one request does
 * it — from the passages the reader has already reached.
 */

let dataDir = ''

const seed = () => {
  initDb(dataDir)
  const db = getDb()
  db.setSetting('ai', JSON.stringify({
    provider: 'custom',
    baseUrl: 'https://gateway.test/v1',
    model: 'mock/model',
    apiKey: 'k',
  }))
  db.replaceBookChunks('book-1', 'hash', [
    {
      section_index: 0,
      chapter: 'Chapter 1',
      chunk_index: 0,
      char_start: 0,
      char_end: 120,
      text: 'Margo crossed the river with the ferryman every morning. Margo knew the crossing well.',
    },
    {
      section_index: 1,
      chapter: 'Chapter 2',
      chunk_index: 0,
      char_start: 0,
      char_end: 120,
      text: 'And then the ferry sank, and nobody was ever found again in the river.',
    },
  ], 240)
}

afterEach(async () => {
  vi.unstubAllGlobals()
  closeDb()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
  dataDir = ''
})

describe('identifying a character on demand', () => {
  it('writes the character into the cast', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-char-lookup-'))
    seed()
    const bodies: string[] = []
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          is_character: true,
          name: 'Margo',
          aliases: ['the girl on the slip'],
          description: 'A girl who crosses the river every morning with the ferryman.',
        }) } }],
      }), { status: 200 })
    }))

    const result = await lookupCharacterOnDemand('book-1', 'Margo', 0, false)
    expect(result.found).toBe(true)
    expect(result.message).toContain('Margo')
    // the character is now in the cast — the panel and get_character find it
    const cast = getDb().listBookCharacters('book-1')
    expect(cast.map(c => c.name)).toContain('Margo')
    expect(cast[0]?.description).toContain('crosses the river')
  })

  it('never sends a passage from beyond the reader\'s position', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-char-gate-'))
    seed()
    const bodies: string[] = []
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ is_character: true, name: 'Margo', aliases: [], description: 'A girl.' }) } }],
      }), { status: 200 })
    }))

    await lookupCharacterOnDemand('book-1', 'ferryman', 0, false)
    // the ending is not in the prompt
    expect(bodies.join('')).not.toContain('the ferry sank')
  })

  it('says so plainly when the name is not in the part read', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-char-missing-'))
    seed()
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await lookupCharacterOnDemand('book-1', 'Nobody', 0, false)
    expect(result.found).toBe(false)
    expect(result.message).toContain('could not find')
    // no provider request was made for a name that is not there
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never overwrites a description the reader wrote', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-char-user-'))
    seed()
    const now = Date.now()
    getDb().insertBookCharacter({
      id: 'char-1',
      book_id: 'book-1',
      name: 'Margo',
      norm: 'margo',
      aliases: '[]',
      description: 'The automated description.',
      user_description: 'My own description of Margo.',
      user_name: null,
      first_section: 0,
      last_section: 0,
      mention_count: 1,
      created_at: now,
      updated_at: now,
    })
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          is_character: true, name: 'Margo', aliases: [], description: 'The automated description.',
        }) } }],
      }), { status: 200 })
    }))

    await lookupCharacterOnDemand('book-1', 'Margo', 0, false)
    const row = getDb().listBookCharacters('book-1')[0]
    expect(row?.user_description).toBe('My own description of Margo.')
  })
})

describe('the character lookup contract', () => {
  it('names the character and the passages', () => {
    const prompt = buildCharacterLookupPrompt('Margo', ['[Chapter 1]\nMargo waited.'])
    expect(prompt.system).toContain('Margo')
    expect(prompt.system).toContain('ONLY')
    expect(prompt.user).toContain('Margo waited.')
  })

  it('reads the model\'s answer', () => {
    const parsed = parseCharacterLookup('{"is_character":true,"name":"Margo","aliases":["the girl"],"description":"A girl."}')
    expect(parsed).toMatchObject({ isCharacter: true, name: 'Margo', description: 'A girl.' })
    expect(parsed?.aliases).toEqual(['the girl'])
  })

  it('reads "not a character" as a no', () => {
    expect(parseCharacterLookup('{"is_character":false}')?.isCharacter).toBe(false)
    expect(parseCharacterLookup('not json')).toBeNull()
  })
})
