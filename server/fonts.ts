import { randomUUID } from 'node:crypto'
import { writeFileSync, unlinkSync, existsSync } from 'node:fs'
import path from 'node:path'
import { Router } from 'express'
import multer from 'multer'
import { getDb } from './db.ts'

const FONT_MIMES = new Set([
  'font/ttf', 'font/otf', 'font/woff', 'font/woff2',
  'application/font-ttf', 'application/font-otf', 'application/font-woff', 'application/font-woff2',
  'application/x-font-ttf', 'application/x-font-otf', 'application/x-font-woff',
  'application/octet-stream',
])

export function fontsRouter(dataDir: string) {
  const router = Router()
  const uploads = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 },
  })

  router.get('/fonts', (_req, res) => {
    res.json(getDb().listFonts())
  })

  router.post('/fonts', uploads.single('file'), (req, res) => {
    const file = req.file
    if (!file) return res.status(400).json({ error: 'no file' })
    if (!FONT_MIMES.has(file.mimetype)) {
      return res.status(400).json({ error: 'unsupported font type' })
    }
    const id = randomUUID()
    const ext = path.extname(file.originalname).toLowerCase() || '.ttf'
    const relFile = `fonts/${id}${ext}`
    writeFileSync(path.join(dataDir, relFile), file.buffer)
    const name = (file.originalname.replace(/\.[^.]+$/, '') || 'Custom Font')
      .replace(/["\n]/g, ' ')
      .trim()
    const row = {
      id,
      name,
      file: relFile,
      mime: file.mimetype === 'application/octet-stream'
        ? 'font/woff2'
        : file.mimetype,
      size: file.size,
      created_at: Date.now(),
    }
    getDb().insertFont(row)
    res.status(201).json(row)
  })

  router.get('/fonts/:id/file', (req, res) => {
    const row = getDb().getFont(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    const file = path.join(dataDir, row.file)
    if (!existsSync(file)) return res.status(404).json({ error: 'file missing' })
    res.setHeader('Content-Type', row.mime || 'font/woff2')
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.sendFile(file)
  })

  router.delete('/fonts/:id', (req, res) => {
    const row = getDb().getFont(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    getDb().deleteFont(req.params.id)
    const f = path.join(dataDir, row.file)
    if (existsSync(f)) unlinkSync(f)
    res.json({ ok: true })
  })

  return router
}
