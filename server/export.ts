import { Router } from 'express'
import { getDb } from './db.ts'

/* Notebook export: annotations (highlights/underlines with notes),
   bookmarks and journal notes in three formats:
   - json  Readwise-compatible {"highlights": [...]}
   - csv   flat table for spreadsheets
   - md    a readable markdown document grouped by kind/chapter */

const COLOR_NAMES: Record<string, string> = {
  yellow: 'yellow',
  green: 'green',
  blue: 'blue',
  pink: 'pink',
  purple: 'purple',
  orange: 'orange',
}

function escCsv(v: string): string {
  const s = v.replace(/"/g, '""').replace(/\r?\n/g, ' ')
  // neutralize spreadsheet formula injection (leading = + - @) — book and
  // note content are untrusted text that spreadsheets would otherwise run
  return `"${/^[=+\-@]/.test(s) ? `'${s}` : s}"`
}

function excerpt(a: { excerpt: string | null; note: string | null }): string {
  return (a.excerpt ?? a.note ?? '').trim()
}

export function exportRouter() {
  const router = Router()

  router.get('/books/:id/export', (req, res) => {
    const book = getDb().getBook(req.params.id)
    if (!book) return res.status(404).json({ error: 'not found' })
    const format = String(req.query.format ?? 'json').toLowerCase()
    if (!['json', 'csv', 'md'].includes(format)) {
      return res.status(400).json({ error: 'format must be json, csv or md' })
    }

    const annotations = getDb().listAnnotations(book.id)
    const bookmarks = getDb().listBookmarks(book.id)
    const notes = getDb().listBookNotes(book.id)
    const title = book.title
    const author = book.author || 'Unknown author'

    if (format === 'json') {
      // Readwise expects title/author/source/source_url/category — the
      // previous book_title/book_author shape was mis-mapped on import
      const highlights = [
        ...annotations.map(a => ({
          text: excerpt(a),
          title,
          author,
          source: 'zreader',
          source_url: '',
          category: 'books',
          note: a.note ?? '',
          color: a.kind === 'highlight' ? (COLOR_NAMES[a.color ?? ''] ?? 'yellow') : '',
          type: a.kind,
          location: a.cfi,
          highlighted_at: new Date(a.created_at).toISOString(),
        })),
        ...notes.map(n => ({
          text: n.content,
          title,
          author,
          source: 'zreader',
          source_url: '',
          category: 'books',
          note: '',
          color: '',
          type: 'journal',
          location: '',
          highlighted_at: new Date(n.updated_at).toISOString(),
        })),
      ]
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Content-Disposition', `attachment; filename="${title.replace(/[^\w ]/g, '').slice(0, 60)}-highlights.json"`)
      res.send(JSON.stringify({ highlights }, null, 2))
      return
    }

    if (format === 'csv') {
      const rows = [
        ['book_title', 'book_author', 'highlighted_at', 'color', 'type', 'note', 'text'],
        ...annotations.map(a => [
          title, author,
          new Date(a.created_at).toISOString(),
          a.kind === 'highlight' ? (COLOR_NAMES[a.color ?? ''] ?? 'yellow') : '',
          a.kind,
          a.note ?? '',
          excerpt(a),
        ]),
        ...bookmarks.map(b => [title, author, new Date(b.created_at).toISOString(), '', 'bookmark', '', b.label]),
        ...notes.map(n => [title, author, new Date(n.updated_at).toISOString(), '', 'journal', '', n.content]),
      ]
      res.setHeader('Content-Type', 'text/csv')
      res.setHeader('Content-Disposition', `attachment; filename="${title.replace(/[^\w ]/g, '').slice(0, 60)}-highlights.csv"`)
      res.send(rows.map(r => r.map(escCsv).join(',')).join('\n'))
      return
    }

    // markdown
    const md = [
      `# ${title}`,
      `*${author}*`,
      '',
      '## Highlights',
      ...(annotations.length ? annotations.map(a => [
        `- ${excerpt(a)}`,
        a.note ? `  > Note: ${a.note}` : null,
      ].filter(Boolean).join('\n')) : ['_None yet._']),
      '',
      '## Bookmarks',
      ...(bookmarks.length ? bookmarks.map(b => `- ${b.label}`) : ['_None yet._']),
      '',
      '## Journal',
      ...(notes.length ? notes.map(n => `- ${n.content}`) : ['_None yet._']),
    ].join('\n')
    res.setHeader('Content-Type', 'text/markdown')
    res.setHeader('Content-Disposition', `attachment; filename="${title.replace(/[^\w ]/g, '').slice(0, 60)}.md"`)
    res.send(md)
  })

  return router
}
