import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, afterEach } from 'vitest'
import { getCharacterExtractionJob, startCharacterExtractionJob } from './aiJobs.ts'
import { closeDb, initDb } from './db.ts'

afterEach(() => closeDb())

describe('server-side character extraction jobs', () => {
  it('continues extraction independently and exposes a terminal result', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-jobs-'))
    try {
      const db = initDb(dataDir)
      db.insertBook({
        id: 'job-book', title: 'Job Book', author: 'Author', file: 'files/book.epub',
        file_mime: 'application/epub+zip', cover: null, cover_mime: null, size: 1,
        publisher: null, language: 'en', published_date: null, description: null,
        series: null, series_index: null, page_count: 1, favorite: 0, status: null,
        meta_parsed: 1, progress_cfi: null, progress_fraction: null,
        created_at: Date.now(), updated_at: Date.now(),
      })

      const started = startCharacterExtractionJob('job-book', 0, false)
      expect(['queued', 'running', 'failed']).toContain(started.status)
      let job = getCharacterExtractionJob(started.id)
      for (let i = 0; i < 20 && job && (job.status === 'queued' || job.status === 'running'); i++) {
        await new Promise(resolve => setTimeout(resolve, 5))
        job = getCharacterExtractionJob(started.id)
      }

      expect(job?.status).toBe('failed')
      expect(job?.result?.diagnostic?.code).toBe('no-index')
      expect(db.getAiJob(started.id)?.status).toBe('failed')
      expect(db.getAiJob(started.id)?.result_json).toContain('no-index')
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
