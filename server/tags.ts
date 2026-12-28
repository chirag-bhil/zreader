import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { getDb } from './db.ts'

export function tagsRouter() {
  const router = Router()

  router.get('/tags', (_req, res) => {
    res.json(getDb().listTags())
  })

  router.post('/tags', (req, res) => {
    const name = String(req.body?.name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'name required' })
    const row = { id: randomUUID(), name, created_at: Date.now() }
    try {
      getDb().insertTag(row)
    } catch {
      return res.status(409).json({ error: 'tag already exists' })
    }
    res.status(201).json(row)
  })

  router.delete('/tags/:id', (req, res) => {
    getDb().deleteTag(req.params.id)
    res.json({ ok: true })
  })

  router.put('/tags/:id/books', (req, res) => {
    const existing = getDb().getTag(req.params.id)
    if (!existing) return res.status(404).json({ error: 'tag not found' })
    const ids = Array.isArray(req.body?.bookIds)
      ? req.body.bookIds.filter((x: unknown): x is string => typeof x === 'string')
      : []
    // silently drop ids of books that no longer exist — a stale client list
    // must not brick the whole membership write
    const known = ids.filter((id: string) => getDb().getBook(id) != null)
    getDb().setTagBooks(req.params.id, known)
    res.json({ ok: true })
  })

  router.post('/tags/:id/books/:bookId', (req, res) => {
    const existing = getDb().getTag(req.params.id)
    if (!existing) return res.status(404).json({ error: 'tag not found' })
    if (!getDb().getBook(req.params.bookId)) return res.status(404).json({ error: 'book not found' })
    getDb().addTagBook(req.params.id, req.params.bookId)
    res.json({ ok: true })
  })

  router.delete('/tags/:id/books/:bookId', (req, res) => {
    const existing = getDb().getTag(req.params.id)
    if (!existing) return res.status(404).json({ error: 'tag not found' })
    getDb().removeTagBook(req.params.id, req.params.bookId)
    res.json({ ok: true })
  })

  return router
}
