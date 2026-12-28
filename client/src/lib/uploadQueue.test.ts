import { describe, expect, it } from 'vitest'
import { isSupportedBookFile, summarizeUploadQueue } from './uploadQueue'

describe('upload queue helpers', () => {
  it('accepts EPUB and TXT files case-insensitively', () => {
    expect(isSupportedBookFile(new File([], 'Novel.EPUB'))).toBe(true)
    expect(isSupportedBookFile(new File([], 'notes.txt'))).toBe(true)
    expect(isSupportedBookFile(new File([], 'cover.pdf'))).toBe(false)
  })

  it('summarizes queued work by status', () => {
    expect(summarizeUploadQueue([
      { status: 'queued' },
      { status: 'parsing' },
      { status: 'ready' },
      { status: 'ready' },
      { status: 'uploading' },
      { status: 'done' },
      { status: 'error' },
    ])).toEqual({ queued: 1, parsing: 1, ready: 2, uploading: 1, done: 1, error: 1 })
  })
})
