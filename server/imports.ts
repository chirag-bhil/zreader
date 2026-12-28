import { Router } from 'express'
import multer from 'multer'
import { importReadestAnnotations, importReadestBackup } from './readest-import.ts'
import { importBookBuffer } from './books.ts'
import { safeFetch } from './ssrf.ts'

/* Import routes for Readest exports (full library backup zip, per-book
   annotations JSON) and direct URL downloads. */

const MAX_DOWNLOAD = 500 * 1024 * 1024

export function importsRouter(dataDir: string) {
  const router = Router()
  const uploads = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 },
  })

  router.post('/import/readest-backup', uploads.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'no file' })
    try {
      const report = importReadestBackup(dataDir, new Uint8Array(req.file.buffer))
      res.json(report)
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed' })
    }
  })

  router.post('/import/readest-annotations/:bookId', uploads.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'no file' })
    try {
      res.json(importReadestAnnotations(String(req.params.bookId), new Uint8Array(req.file.buffer)))
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed' })
    }
  })

  router.post('/import/url', async (req, res) => {
    const url = String(req.body?.url ?? '').trim()
    if (!/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: 'Enter a valid http(s) URL' })
    }
    try {
      const resp = await safeFetch(url, {
        signal: AbortSignal.timeout(120_000),
        headers: { 'User-Agent': 'zreader/0.5 (+self-hosted ebook reader)' },
      })
      if (!resp.ok) throw new Error(`Download failed: HTTP ${resp.status}`)
      const declared = Number(resp.headers.get('content-length') ?? 0)
      if (declared > MAX_DOWNLOAD) throw new Error('File is larger than the 500 MB limit')
      const reader = resp.body?.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            total += value.length
            if (total > MAX_DOWNLOAD) throw new Error('File is larger than the 500 MB limit')
            chunks.push(value)
          }
        }
      }
      const buf = reader
        ? (() => {
            const out = new Uint8Array(total)
            let offset = 0
            for (const c of chunks) {
              out.set(c, offset)
              offset += c.length
            }
            return out
          })()
        : new Uint8Array(await resp.arrayBuffer())
      const name = (() => {
        try {
          const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? ''
          return last.length <= 120 ? last : ''
        } catch {
          return ''
        }
      })()
      const result = importBookBuffer(dataDir, buf, name || 'book.epub')
      if (!result.ok) return res.status(400).json({ error: result.error })
      res.status(201).json({ book: result.book })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed' })
    }
  })

  return router
}
