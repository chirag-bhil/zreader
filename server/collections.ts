import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { getDb } from './db.ts'

export function collectionsRouter() {
  const router = Router()

  router.get('/collections', (_req, res) => {
    res.json(getDb().listCollections())
  })

  router.post('/collections', (req, res) => {
    const name = String(req.body?.name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'name required' })
    const row = { id: randomUUID(), name, created_at: Date.now() }
    try {
      getDb().insertCollection(row)
    } catch {
      return res.status(409).json({ error: 'collection already exists' })
    }
    res.status(201).json(row)
  })

  router.patch('/collections/:id', (req, res) => {
    const existing = getDb().getCollection(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const name = String(req.body?.name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'name required' })
    try {
      getDb().renameCollection(req.params.id, name)
    } catch {
      return res.status(409).json({ error: 'collection already exists' })
    }
    res.json({ ...existing, name })
  })

  router.delete('/collections/:id', (req, res) => {
    const existing = getDb().getCollection(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    getDb().deleteCollection(req.params.id)
    res.json({ ok: true })
  })

  router.put('/collections/:id/books', (req, res) => {
    const existing = getDb().getCollection(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const ids = Array.isArray(req.body?.bookIds)
      ? req.body.bookIds.filter((x: unknown) => typeof x === 'string')
      : []
    getDb().setCollectionBooks(req.params.id, ids)
    res.json({ ok: true })
  })

  router.post('/collections/:id/books/:bookId', (req, res) => {
    const existing = getDb().getCollection(req.params.id)
    if (!existing) return res.status(404).json({ error: 'collection not found' })
    if (!getDb().getBook(req.params.bookId)) return res.status(404).json({ error: 'book not found' })
    getDb().addCollectionBook(req.params.id, req.params.bookId)
    res.json({ ok: true })
  })

  router.delete('/collections/:id/books/:bookId', (req, res) => {
    const existing = getDb().getCollection(req.params.id)
    if (!existing) return res.status(404).json({ error: 'collection not found' })
    getDb().removeCollectionBook(req.params.id, req.params.bookId)
    res.json({ ok: true })
  })

  return router
}
