import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { getDb, type ProofreadRuleRow } from './db.ts'

// find-and-replace proofread rules (Readest ProofreadRules port): rules are
// per-book or global (book_id NULL); applied to section text at load time by
// the client (client/src/lib/proofread.ts)
export function proofreadRouter() {
  const router = Router()

  router.get('/proofread/rules', (req, res) => {
    const bookId = typeof req.query.book_id === 'string' && req.query.book_id
      ? req.query.book_id
      : undefined
    res.json({ rules: getDb().listProofreadRules(bookId) })
  })

  router.post('/proofread/rules', (req, res) => {
    const b = req.body ?? {}
    const pattern = typeof b.pattern === 'string' ? b.pattern.trim().slice(0, 500) : ''
    if (!pattern) return res.status(400).json({ error: 'pattern is required' })
    if (b.isRegex === true) {
      try {
        new RegExp(pattern)
      } catch {
        // an invalid regex would throw on every section load client-side,
        // breaking the book until the rule is deleted manually
        return res.status(400).json({ error: 'Invalid regular expression' })
      }
    }
    const bookId = typeof b.book_id === 'string' && b.book_id.trim()
      ? b.book_id.trim()
      : null
    if (bookId && !getDb().getBook(bookId)) {
      return res.status(404).json({ error: 'book not found' })
    }
    const db = getDb()
    const max = db.listProofreadRules(bookId ?? undefined)
      .reduce((m, r) => Math.max(m, r.rule_order), -1)
    const now = Date.now()
    const row: ProofreadRuleRow = {
      id: randomUUID(),
      book_id: bookId,
      pattern,
      replacement: typeof b.replacement === 'string' ? b.replacement.slice(0, 500) : '',
      case_sensitive: b.caseSensitive === false ? 0 : 1,
      whole_word: b.wholeWord === false ? 0 : 1,
      is_regex: b.isRegex === true ? 1 : 0,
      enabled: 1,
      rule_order: max + 1,
      created_at: now,
      updated_at: now,
    }
    db.insertProofreadRule(row)
    res.status(201).json({ rule: row })
  })

  router.patch('/proofread/rules/:id', (req, res) => {
    const db = getDb()
    const existing = db.getProofreadRule(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const b = req.body ?? {}
    const patch: Parameters<typeof db.updateProofreadRule>[1] = {}
    if (typeof b.pattern === 'string' && b.pattern.trim()) {
      const pattern = b.pattern.trim().slice(0, 500)
      const isRegex = typeof b.isRegex === 'boolean'
        ? b.isRegex
        : existing.is_regex === 1
      if (isRegex) {
        try {
          new RegExp(pattern)
        } catch {
          return res.status(400).json({ error: 'Invalid regular expression' })
        }
      }
      patch.pattern = pattern
    }
    if (typeof b.replacement === 'string') patch.replacement = b.replacement.slice(0, 500)
    if (typeof b.caseSensitive === 'boolean') patch.case_sensitive = b.caseSensitive ? 1 : 0
    if (typeof b.wholeWord === 'boolean') patch.whole_word = b.wholeWord ? 1 : 0
    if (typeof b.isRegex === 'boolean') patch.is_regex = b.isRegex ? 1 : 0
    if (typeof b.enabled === 'boolean') patch.enabled = b.enabled ? 1 : 0
    db.updateProofreadRule(existing.id, patch)
    res.json({ rule: db.getProofreadRule(existing.id) })
  })

  router.delete('/proofread/rules/:id', (req, res) => {
    const db = getDb()
    if (!db.getProofreadRule(req.params.id)) return res.status(404).json({ error: 'not found' })
    db.deleteProofreadRule(req.params.id)
    res.json({ ok: true })
  })

  return router
}
