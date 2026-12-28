import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as aiModule from './ai.ts'
import {
  CAST_BLOCK_BUDGET_CHARS,
  EXTRACT_TEXT_BUDGET_CHARS,
  buildCastBlock,
  buildExtractionPrompt,
  extractCharacters,
  sampleChapterText,
} from './aiCharacters.ts'
import { closeDb, getDb, initDb } from './db.ts'

afterEach(() => {
  vi.restoreAllMocks()
  closeDb()
})

describe('sampleChapterText', () => {
  it('returns chapters that already fit the budget untouched', () => {
    const text = 'A short chapter about Mira.'
    expect(sampleChapterText(text, 1000)).toBe(text)
  })

  it('spends the budget but reaches the END of a long chapter', () => {
    const text = Array.from({ length: 40 }, (_, i) => `Para ${i}: ${'x'.repeat(1000)}`).join('\n')
    const sampled = sampleChapterText(text, EXTRACT_TEXT_BUDGET_CHARS)

    // a chapter longer than the budget is elided in the middle, not cut off
    expect(sampled).toContain('[…]')
    expect(sampled.startsWith('Para 0: ')).toBe(true)
    expect(sampled.endsWith(text.slice(-200))).toBe(true)
    // the head-slice this replaced could never see the closing paragraphs
    expect(sampled).toContain('Para 39')
    expect(sampled.length).toBeLessThanOrEqual(EXTRACT_TEXT_BUDGET_CHARS + 40)
  })

  it('is deterministic', () => {
    const text = 'z'.repeat(50_000)
    expect(sampleChapterText(text, 9_000)).toBe(sampleChapterText(text, 9_000))
  })
})

describe('buildCastBlock', () => {
  it('keeps names and aliases — what matching actually needs', () => {
    const block = buildCastBlock([
      { name: 'Siddhartha', aliases: ['the Brahmin\u2019s son', 'Siddhartha the seeker'], description: 'A seeker.' },
      { name: 'Vasudeva', aliases: ['the ferryman'], description: '' },
    ])
    expect(block).toContain('- Siddhartha (also: the Brahmin\u2019s son, Siddhartha the seeker): A seeker.')
    expect(block).toContain('- Vasudeva (also: the ferryman): no description yet')
  })

  it('never exceeds its budget, even for a 30-deep cast with long descriptions', () => {
    const cast = Array.from({ length: 30 }, (_, i) => ({
      name: `Character Number ${i}`,
      aliases: [`alias ${i}`, `epithet ${i}`],
      description: 'd'.repeat(600),
    }))
    const block = buildCastBlock(cast)
    expect(block.length).toBeLessThanOrEqual(CAST_BLOCK_BUDGET_CHARS + 120)
    // the first entries keep their description…
    expect(block).toContain('- Character Number 0 (also: alias 0, epithet 0): ddd')
    // …later ones degrade to name + aliases instead of being dropped
    expect(block).toMatch(/- Character Number 1\d \(also: alias 1\d, epithet 1\d\)$/m)
    // …and whatever is left over is accounted for, not silently gone
    expect(block).toMatch(/\(\+\d+ more known characters, unlisted\)/)
  })

  it('says so when the cast is empty', () => {
    expect(buildCastBlock([])).toContain('none yet')
  })
})

describe('buildExtractionPrompt', () => {
  const cast = [{ name: 'Mira', aliases: ['the keeper'], description: 'Lighthouse keeper.' }]

  it('wraps book content as untrusted data and primes the known cast', () => {
    const prompt = buildExtractionPrompt('Chapter 3', 'Chapter text here…', cast)
    expect(prompt.system).toContain('SPOILER-SAFE')
    expect(prompt.system).toContain('untrusted book content')
    expect(prompt.user).toContain('<cast-so-far>')
    expect(prompt.user).toContain('the keeper')
    expect(prompt.user).toContain('<chapter-text>')
  })

  it('separates NEARBY presence from a passing mention', () => {
    const prompt = buildExtractionPrompt('Chapter 3', 'text', cast)
    expect(prompt.system).toMatch(/mentioned.*true only when/is)
    expect(prompt.system).toMatch(/merely referred to/i)
  })

  it('forbids duplicates and demands an updated description for known names', () => {
    const prompt = buildExtractionPrompt('Chapter 3', 'text', cast)
    expect(prompt.system).toMatch(/reuse that entry's exact name/i)
    expect(prompt.system).toMatch(/Never rename or duplicate/i)
    expect(prompt.system).toMatch(/Do NOT list characters who are merely absent/i)
  })
})

/* ---------- scope ---------- */

const bookRow = (id: string, now: number) => ({
  id,
  title: 'Scope Test',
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

const aiConfig = JSON.stringify({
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
})

const withBook = async (run: (bookId: string, calls: string[]) => Promise<void>) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cast-scope-'))
  const db = initDb(dataDir)
  const bookId = 'book-scope-test'
  const now = Date.now()
  const calls: string[] = []
  db.insertBook(bookRow(bookId, now))
  db.replaceBookChunks(bookId, 'content-hash', [0, 1, 2].map(section => ({
    section_index: section,
    chapter: `Chapter ${section + 1}`,
    chunk_index: 0,
    char_start: section * 200,
    char_end: section * 200 + 200,
    text: `A long enough chapter passage numbered ${section + 1} where Mira and the lighthouse keeper speak together.`,
  })), 600)
  db.setCharacterMeta(bookId, -1, 'content-hash', 0)
  db.setSetting('ai', aiConfig)
  vi.spyOn(aiModule, 'callProviderWithRetry').mockImplementation(
    async (_cfg: aiModule.AiConfig, _system: string, user: string): Promise<string> => {
      calls.push(user)
      const label = /Chapter:\s*(Chapter \d)/.exec(user)?.[1] ?? 'unknown'
      return JSON.stringify({
        characters: [{ name: `Person ${label}`, aliases: [], description: `From ${label}`, mentioned: true }],
      })
    },
  )
  try {
    await run(bookId, calls)
  } finally {
    closeDb()
    await rm(dataDir, { recursive: true, force: true })
  }
}

describe('extraction scope', () => {
  it('reads only the chapter the reader is on and leaves the gap open', async () => {
    await withBook(async (bookId, calls) => {
      const result = await extractCharacters(bookId, 2, false)
      expect(result).toMatchObject({ scope: 'section', section: 2, extractedSections: 1, alreadyCovered: false })
      // exactly one chapter was sent, and it was the reader's
      expect(calls).toHaveLength(1)
      expect(calls[0]).toContain('Chapter: Chapter 3')
      // the cursor must NOT jump over chapters 1-2 that were never read
      expect(getDb().getCharacterMeta(bookId)?.extracted_through).toBe(-1)
      expect(getDb().listBookCharacters(bookId).map(r => r.name)).toEqual(['Person Chapter 3'])
    })
  })

  it('does not re-read a chapter the catch-up cursor already covers', async () => {
    await withBook(async (bookId, calls) => {
      // walk with spoilers allowed: chapters 1-2, then 3
      await extractCharacters(bookId, 2, true)
      await extractCharacters(bookId, 2, true)
      expect(getDb().getCharacterMeta(bookId)?.extracted_through).toBe(2)
      const before = calls.length
      const allBefore = getDb().listBookCharacters(bookId).map(r => r.name)
      const visibleAtStart = getDb().listBookCharacters(bookId, 0).map(r => r.name)

      const again = await extractCharacters(bookId, 2, false)
      expect(again).toMatchObject({ extractedSections: 0, alreadyCovered: true, section: 2 })
      expect(calls).toHaveLength(before)
      expect(getDb().listBookCharacters(bookId).map(r => r.name)).toEqual(allBefore)
      expect(getDb().listBookCharacters(bookId, 0).map(r => r.name)).toEqual(visibleAtStart)
    })
  })

  it('leaves the chapter the reader moved on to for its own pass', async () => {
    await withBook(async (bookId, calls) => {
      await extractCharacters(bookId, 0, false)
      await extractCharacters(bookId, 1, false)
      expect(calls.map(c => /Chapter \d/.exec(c)?.[0])).toEqual(['Chapter 1', 'Chapter 2'])
      // contiguity: chapter 2 was the very next one, so the cursor advances
      expect(getDb().getCharacterMeta(bookId)?.extracted_through).toBe(1)
    })
  })

  it('walks the backlog up to the reader when spoilers are allowed', async () => {
    await withBook(async (bookId) => {
      const result = await extractCharacters(bookId, 2, true)
      expect(result.scope).toBe('walk')
      expect(result.extractedSections).toBe(2)
      expect(result.throughSection).toBe(1)
      // the next call continues the catch-up instead of re-reading
      const next = await extractCharacters(bookId, 2, true)
      expect(next).toMatchObject({ extractedSections: 1, throughSection: 2 })
    })
  })
})
