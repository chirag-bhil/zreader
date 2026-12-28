import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { selectRecapSource, selectSummarySource } from './aiSummarySource.ts'

/* The reported leak: "Summarize book" sent the ENDING to the provider and
 * showed it, even with the spoiler-free switch on. The server owns the text
 * now — these tests prove the ending cannot leave the machine.
 */

const SECTIONS = [
  { label: 'Chapter 1 — The Crossing', text: 'Margo waited on the slip at the mouth of the river.' },
  { label: 'Chapter 2 — The Letter', text: 'The letter arrived on a grey morning, addressed to nobody at all.' },
  { label: 'Chapter 3 — The Ending', text: 'And then the ferry sank, and nobody was ever found again.' },
]

let dataDir = ''

const seed = () => {
  initDb(dataDir)
  getDb().replaceBookChunks('book-1', 'hash', SECTIONS.flatMap((section, index) => [{
    section_index: index,
    chapter: section.label,
    chunk_index: 0,
    char_start: 0,
    char_end: section.text.length,
    text: section.text,
  }]), 300)
}

afterEach(async () => {
  closeDb()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
  dataDir = ''
})

describe('the summary source', () => {
  it('never includes a section beyond the reader in spoiler-free mode', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-summary-gate-'))
    seed()

    const source = selectSummarySource('book-1', {
      currentSection: 1,
      allowSpoilers: false,
      maxInputTokens: 4000,
      scope: 'book',
    })
    expect(source).not.toBeNull()
    expect(source!.text).toContain('The letter arrived')
    // the ending must not be in the text the provider sees
    expect(source!.text).not.toContain('the ferry sank')
    expect(source!.sectionsUsed).toEqual([1, 2])
    expect(source!.totalSections).toBe(3)
    expect(source!.coverage).toBe('complete')
  })

  it('includes the whole book when the reader allows spoilers', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-summary-full-'))
    seed()

    const source = selectSummarySource('book-1', {
      currentSection: 0,
      allowSpoilers: true,
      maxInputTokens: 4000,
      scope: 'book',
    })
    expect(source!.text).toContain('the ferry sank')
    expect(source!.sectionsUsed).toEqual([1, 2, 3])
  })

  it('cuts the current chapter where the reader stopped', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-summary-fraction-'))
    initDb(dataDir)
    // two chunks, so the cut lands between them
    getDb().replaceBookChunks('book-1', 'hash', [
      {
        section_index: 0,
        chapter: 'Chapter 1',
        chunk_index: 0,
        char_start: 0,
        char_end: 50,
        text: 'A'.repeat(50),
      },
      {
        section_index: 0,
        chapter: 'Chapter 1',
        chunk_index: 1,
        char_start: 50,
        char_end: 100,
        text: 'B'.repeat(50),
      },
    ], 100)

    const source = selectSummarySource('book-1', {
      currentSection: 0,
      sectionFraction: 0.5,
      allowSpoilers: false,
      maxInputTokens: 4000,
      scope: 'book',
    })
    expect(source).not.toBeNull()
    // half of the chapter is in, and the app says the chapter was cut
    expect(source!.partialLastSection).toBe(true)
    expect(source!.text).toContain('A'.repeat(50))
    expect(source!.text).not.toContain('B'.repeat(50))
  })

  it('fits a small model instead of overrunning its window', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-summary-budget-'))
    initDb(dataDir)
    const big = 'The river was cold and the letter never came. '.repeat(200)
    getDb().replaceBookChunks('book-2', 'hash', Array.from({ length: 6 }, (_, index) => ({
      section_index: index,
      chapter: `Chapter ${index + 1}`,
      chunk_index: 0,
      char_start: 0,
      char_end: big.length,
      text: big,
    })), big.length * 6)

    const source = selectSummarySource('book-2', {
      currentSection: 5,
      allowSpoilers: false,
      maxInputTokens: 800,
      scope: 'book',
    })
    expect(source).not.toBeNull()
    // the source must fit the budget the model was given
    expect(source!.text.length).toBeLessThan(800 * 4)
    expect(source!.coverage).toBe('sampled')
    expect(source!.sectionsUsed.length).toBeLessThan(6)
  })

  it('returns nothing for a book that is not indexed', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-summary-noidx-'))
    initDb(dataDir)
    expect(selectSummarySource('book-x', {
      currentSection: 0,
      allowSpoilers: false,
      maxInputTokens: 4000,
      scope: 'book',
    })).toBeNull()
  })

  it('keeps the reader\'s own chapter when a chapter is asked for', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-summary-chapter-'))
    seed()

    const source = selectSummarySource('book-1', {
      currentSection: 1,
      allowSpoilers: false,
      maxInputTokens: 4000,
      scope: 'chapter',
    })
    expect(source!.text).toContain('The letter arrived')
    expect(source!.text).not.toContain('the ferry sank')
    expect(source!.text).not.toContain('Margo waited')
  })
})

describe('the recap source ("story so far")', () => {
  const seedWithHalves = async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-recap-fraction-'))
    initDb(dataDir)
    // section 0 in two chunks, so the fraction cut lands between them; a
    // later section stands in for everything the reader has not reached
    getDb().replaceBookChunks('book-1', 'hash', [
      {
        section_index: 0,
        chapter: 'Chapter 1',
        chunk_index: 0,
        char_start: 0,
        char_end: 50,
        text: 'A'.repeat(50),
      },
      {
        section_index: 0,
        chapter: 'Chapter 1',
        chunk_index: 1,
        char_start: 50,
        char_end: 100,
        text: 'B'.repeat(50),
      },
      {
        section_index: 1,
        chapter: 'Chapter 2 — The Ending',
        chunk_index: 0,
        char_start: 0,
        char_end: 40,
        text: 'the ending nobody read yet',
      },
    ], 140)
  }

  it('cuts the current chapter where the reader stopped (the recap leaked it before)', async () => {
    await seedWithHalves()

    const source = selectRecapSource('book-1', {
      currentSection: 0,
      sectionFraction: 0.5,
      allowSpoilers: false,
      maxInputTokens: 4000,
    })
    expect(source).not.toBeNull()
    expect(source!.text).toContain('A'.repeat(50))
    // the unread half of the CURRENT chapter must not reach the model —
    // a recap that contains the chapter's ending is a leak
    expect(source!.text).not.toContain('B'.repeat(50))
    // nor anything from later sections
    expect(source!.text).not.toContain('the ending nobody read yet')
    expect(source!.partialLastSection).toBe(true)
  })

  it('never sends the uncut current chapter through the setup block either', async () => {
    await seedWithHalves()
    // a big budget would otherwise carry the whole current section in the
    // "setup" take, which used to bypass the cut entirely
    const source = selectRecapSource('book-1', {
      currentSection: 0,
      sectionFraction: 0.1,
      allowSpoilers: false,
      maxInputTokens: 100_000,
    })
    expect(source!.text).not.toContain('B'.repeat(50))
    expect(source!.text).not.toContain('the ending nobody read yet')
  })

  it('includes the whole book when the reader allows spoilers', async () => {
    await seedWithHalves()

    const source = selectRecapSource('book-1', {
      currentSection: 0,
      sectionFraction: 0.5,
      allowSpoilers: true,
      maxInputTokens: 4000,
    })
    expect(source!.text).toContain('B'.repeat(50))
    expect(source!.text).toContain('the ending nobody read yet')
    expect(source!.partialLastSection).toBe(false)
  })
})
