import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { selectRecapSource } from './aiSummarySource.ts'

/* "Story so far" — the feature readers miss most in an e-reader.
 *
 *  "Everything up to here" does not fit in one request on a small model, so
 *  the recap takes the two ends that matter: the SETUP the story needs, and
 *  the place the reader is standing. It must never reach past the reader.
 */

let dataDir = ''

const seed = (sections: number) => {
  initDb(dataDir)
  getDb().replaceBookChunks('book-1', 'hash', Array.from({ length: sections }, (_, index) => ({
    section_index: index,
    chapter: `Chapter ${index + 1}`,
    chunk_index: 0,
    char_start: 0,
    char_end: 200,
    text: `Section ${index + 1} body text. `,
  })), sections * 200)
}

afterEach(async () => {
  closeDb()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
  dataDir = ''
})

describe('the recap source', () => {
  it('takes the setup and the reader\'s own place', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-recap-'))
    seed(20)
    const source = selectRecapSource('book-1', {
      currentSection: 14,
      allowSpoilers: false,
      maxInputTokens: 2_000,
    })
    expect(source).not.toBeNull()
    // the beginning (the setup) is in there
    expect(source!.text).toContain('Section 1 body text')
    // and the chapter the reader is in
    expect(source!.text).toContain('Section 15 body text')
  })

  it('never reaches past the reader', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-recap-gate-'))
    seed(20)
    const source = selectRecapSource('book-1', {
      currentSection: 4,
      allowSpoilers: false,
      maxInputTokens: 2_000,
    })
    expect(source).not.toBeNull()
    expect(source!.text).not.toContain('Section 6 body text')
    expect(source!.text).toContain('Section 5 body text')
  })

  it('reaches the whole book when the reader allows spoilers', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-recap-full-'))
    seed(20)
    const source = selectRecapSource('book-1', {
      currentSection: 4,
      allowSpoilers: true,
      maxInputTokens: 4_000,
    })
    expect(source!.text).toContain('Section 1 body text')
    expect(source!.text).toContain('Section 20 body text')
  })

  it('fits the model it was given', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-recap-budget-'))
    initDb(dataDir)
    const big = 'The river was cold and the letter never came. '.repeat(300)
    getDb().replaceBookChunks('book-2', 'hash', Array.from({ length: 12 }, (_, index) => ({
      section_index: index,
      chapter: `Chapter ${index + 1}`,
      chunk_index: 0,
      char_start: 0,
      char_end: big.length,
      text: big,
    })), big.length * 12)

    const source = selectRecapSource('book-2', {
      currentSection: 8,
      allowSpoilers: false,
      maxInputTokens: 1_000,
    })
    expect(source).not.toBeNull()
    expect(source!.text.length).toBeLessThan(1_000 * 4)
  })

  it('returns nothing for a book that is not indexed', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-recap-noidx-'))
    initDb(dataDir)
    expect(selectRecapSource('book-x', {
      currentSection: 0,
      allowSpoilers: false,
      maxInputTokens: 1_000,
    })).toBeNull()
  })
})
