import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { getDb, type AnnotationRow, type BookmarkRow, type BookNoteRow } from './db.ts'

export function notebookRouter() {
  const router = Router()

  router.get('/books/:id/annotations', (req, res) => {
    if (!getDb().getBook(req.params.id)) {
      return res.status(404).json({ error: 'not found' })
    }
    res.json(getDb().listAnnotations(req.params.id))
  })

  router.post('/books/:id/annotations', (req, res) => {
    if (!getDb().getBook(req.params.id)) {
      return res.status(404).json({ error: 'not found' })
    }
    const { id, cfi, kind, color, note, excerpt, style, global } = req.body ?? {}
    if (typeof cfi !== 'string' || !cfi) {
      return res.status(400).json({ error: 'cfi is required' })
    }
    if (kind !== 'highlight' && kind !== 'underline') {
      return res.status(400).json({ error: 'kind must be highlight or underline' })
    }
    const now = Date.now()
    // offline sync: a client-supplied id makes replays idempotent — an
    // existing row with that id is UPDATED instead of duplicated
    const existing = typeof id === 'string' && id ? getDb().getAnnotation(id) : undefined
    if (existing) {
      getDb().updateAnnotation(existing.id, {
        cfi,
        kind,
        color: typeof color === 'string' && color ? color : null,
        note: typeof note === 'string' && note ? note : null,
        excerpt: typeof excerpt === 'string' && excerpt ? excerpt : null,
        style: style === 'squiggly' ? 'squiggly' : null,
        global: global === true ? 1 : 0,
      })
      return res.json({ ...existing, ...req.body })
    }
    const row: AnnotationRow = {
      id: typeof id === 'string' && id ? id : randomUUID(),
      book_id: req.params.id,
      cfi,
      kind,
      color: typeof color === 'string' && color ? color : null,
      note: typeof note === 'string' && note ? note : null,
      excerpt: typeof excerpt === 'string' && excerpt ? excerpt : null,
      style: style === 'squiggly' ? 'squiggly' : null,
      global: global === true ? 1 : 0,
      created_at: now,
      updated_at: now,
    }
    getDb().insertAnnotation(row)
    res.status(201).json(row)
  })

  router.patch('/annotations/:id', (req, res) => {
    const existing = getDb().getAnnotation(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const { kind, color, note, excerpt, cfi, style, global } = req.body ?? {}
    const patch: {
      kind?: string
      color?: string | null
      note?: string | null
      excerpt?: string | null
      cfi?: string
      style?: string | null
      global?: number
    } = {}
    if (kind === 'highlight' || kind === 'underline') patch.kind = kind
    if (typeof color === 'string' || color === null) patch.color = color
    if (typeof note === 'string' || note === null) patch.note = note
    if (typeof excerpt === 'string' || excerpt === null) patch.excerpt = excerpt
    if (typeof cfi === 'string' && cfi) patch.cfi = cfi
    if (style === 'squiggly' || style === null) patch.style = style
    if (typeof global === 'boolean') patch.global = global ? 1 : 0
    getDb().updateAnnotation(existing.id, patch)
    res.json({ ...existing, ...patch })
  })

  router.delete('/annotations/:id', (req, res) => {
    const existing = getDb().getAnnotation(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    getDb().deleteAnnotation(existing.id)
    res.json({ ok: true })
  })

  router.get('/books/:id/bookmarks', (req, res) => {
    if (!getDb().getBook(req.params.id)) {
      return res.status(404).json({ error: 'not found' })
    }
    res.json(getDb().listBookmarks(req.params.id))
  })

  router.post('/books/:id/bookmarks', (req, res) => {
    if (!getDb().getBook(req.params.id)) {
      return res.status(404).json({ error: 'not found' })
    }
    const { cfi, label } = req.body ?? {}
    if (typeof cfi !== 'string' || !cfi) {
      return res.status(400).json({ error: 'cfi is required' })
    }
    const row: BookmarkRow = {
      id: randomUUID(),
      book_id: req.params.id,
      cfi,
      label: typeof label === 'string' && label ? label : 'Bookmark',
      created_at: Date.now(),
    }
    getDb().insertBookmark(row)
    res.status(201).json(row)
  })

  router.delete('/bookmarks/:id', (req, res) => {
    const existing = getDb().getBookmark(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    getDb().deleteBookmark(existing.id)
    res.json({ ok: true })
  })

  router.get('/books/:id/notes', (req, res) => {
    if (!getDb().getBook(req.params.id)) {
      return res.status(404).json({ error: 'not found' })
    }
    res.json(getDb().listBookNotes(req.params.id))
  })

  router.post('/books/:id/notes', (req, res) => {
    if (!getDb().getBook(req.params.id)) {
      return res.status(404).json({ error: 'not found' })
    }
    const content = typeof req.body?.content === 'string'
      ? req.body.content.trim().slice(0, 20000)
      : ''
    if (!content) return res.status(400).json({ error: 'content is required' })
    const now = Date.now()
    const row: BookNoteRow = {
      id: randomUUID(),
      book_id: req.params.id,
      content,
      created_at: now,
      updated_at: now,
    }
    getDb().insertBookNote(row)
    res.status(201).json(row)
  })

  router.patch('/notes/:id', (req, res) => {
    const existing = getDb().getBookNote(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const content = typeof req.body?.content === 'string'
      ? req.body.content.trim().slice(0, 20000)
      : ''
    if (!content) return res.status(400).json({ error: 'content is required' })
    getDb().updateBookNote(existing.id, content)
    res.json({ ...existing, content, updated_at: Date.now() })
  })

  router.delete('/notes/:id', (req, res) => {
    const existing = getDb().getBookNote(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    getDb().deleteBookNote(existing.id)
    res.json({ ok: true })
  })

  router.get('/books/:id/notes/export.md', (req, res) => {
    const db = getDb()
    const book = db.getBook(req.params.id)
    if (!book) return res.status(404).json({ error: 'not found' })
    const q = (s: string | null | undefined) =>
      `"${(s ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', ' ')}"`
    const date = (t: number) => new Date(t).toISOString().slice(0, 10)
    const lines: string[] = [
      '---',
      `title: ${q(book.title)}`,
      `author: ${q(book.author)}`,
      'type: zreader-notes',
      `generated: ${date(Date.now())}`,
      '---',
      '',
      `# ${book.title}`,
      '',
    ]
    const notes = db.listBookNotes(req.params.id)
    if (notes.length) {
      lines.push('## Journal', '')
      for (const n of notes) {
        lines.push(`### ${date(n.created_at)}`, '', n.content, '')
      }
    }
    const annotations = db.listAnnotations(req.params.id)
    if (annotations.length) {
      lines.push('## Highlights', '')
      for (const a of annotations) {
        const kind = a.kind === 'underline' ? 'underline' : 'highlight'
        lines.push(
          a.excerpt ? `> ${a.excerpt.replaceAll('\n', ' ')}` : `> (${kind})`,
          '',
        )
        if (a.note) lines.push(`**Note:** ${a.note}`, '')
        if (a.color && a.kind === 'highlight') lines.push(`*color: ${a.color}*`, '')
      }
    }
    const bookmarks = db.listBookmarks(req.params.id)
    if (bookmarks.length) {
      lines.push('## Bookmarks', '')
      for (const b of bookmarks) {
        lines.push(`- ${b.label} — \`${b.cfi}\``)
      }
    }
    const slug = (book.title || 'notes').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'notes'
    res.setHeader('Content-Disposition', `attachment; filename="${slug}-notes.md"`)
    res.type('text/markdown').send(lines.join('\n'))
  })

  return router
}