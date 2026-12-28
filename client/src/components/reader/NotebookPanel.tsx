import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Download, X, Search, Copy, RefreshCcw, Play } from 'lucide-react'
import type { Annotation, BookNote } from '../../types'
import type { FolViewElement, TOCItem } from '../../lib/foliate'
import { highlightColorHex } from '../../lib/annotations'
import { exportBookNotebook } from '../../api'

type Filter = 'all' | 'highlights' | 'underline' | 'notes'
type StyleFacet = 'highlight' | 'underline' | 'squiggly'

interface Props {
  view: FolViewElement
  bookId: string
  annotations: Annotation[]
  notes: BookNote[]
  loading: boolean
  /** true while this tab is the visible sidebar tab — scrolls the list to
   *  the note nearest the reading position */
  active?: boolean
  /** current reading-position CFI (for nearest-note scroll) */
  currentCfi?: string | null
  onOpen: (a: Annotation) => void
  onRemove: (a: Annotation) => void
  onNote: (a: Annotation, note: string | null) => void
  onAddNote: (content: string) => void
  onUpdateNote: (id: string, content: string) => void
  onRemoveNote: (id: string) => void
  /** enter "paging through annotations" mode (floating prev/next bar) */
  onBrowse?: (cfis: string[], startCfi: string) => void
}

function NoteEditor({ initial, onSave, onCancel }: {
  initial: string
  onSave: (note: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <div className="note-editor">
      <textarea
        autoFocus
        value={value}
        placeholder="Write a note…"
        onChange={e => setValue(e.target.value)}
      />
      <div className="note-editor-actions">
        <button className="btn ghost small" onClick={onCancel}>Cancel</button>
        <button className="btn primary small" onClick={() => onSave(value)}>Save</button>
      </div>
    </div>
  )
}

const fmtDate = (t: number): string => {
  const d = new Date(t)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    + ' · ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

// "3h ago" style relative dates (Readest uses dayjs fromNow)
const fmtRelative = (t: number): string => {
  const diff = Date.now() - t
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d}d ago`
  return fmtDate(t)
}

export const NotebookPanel = memo(function NotebookPanel({
  view, bookId, annotations, notes, loading, active, currentCfi,
  onOpen, onRemove, onNote, onAddNote, onUpdateNote, onRemoveNote, onBrowse,
}: Props) {
  const [filter, setFilter] = useState<Filter>('all')
  const [styleFacet, setStyleFacet] = useState<Set<StyleFacet>>(new Set())
  const [colorFacet, setColorFacet] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [addingNote, setAddingNote] = useState(false)
  const [draftNote, setDraftNote] = useState('')
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const exportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!exportOpen) return
    const onDown = (e: PointerEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [exportOpen])
  const listRef = useRef<HTMLDivElement>(null)

  const matchesFacets = (a: Annotation): boolean => {
    if (styleFacet.size && !styleFacet.has(a.style === 'squiggly' ? 'squiggly' : a.kind)) return false
    if (colorFacet.size && !colorFacet.has(a.color ?? 'yellow')) return false
    return true
  }
  const matchesQuery = (a: Annotation): boolean => {
    if (!query) return true
    const q = query.toLowerCase()
    return (a.excerpt ?? '').toLowerCase().includes(q) || (a.note ?? '').toLowerCase().includes(q)
  }

  const groups = useMemo(() => {
    const indexLabel = new Map<number, string>()
    const walk = (items: TOCItem[] | undefined) => {
      if (!items) return
      for (const it of items) {
        try {
          const r = view.resolveNavigation(it.href)
          if (r?.index != null && !indexLabel.has(r.index)) {
            indexLabel.set(r.index, it.label)
          }
        } catch { /* unparseable href */ }
        walk(it.subitems)
      }
    }
    walk(view.book?.toc as TOCItem[] | undefined)
    const visible = annotations.filter(a =>
      (filter === 'all' ? true
        : filter === 'highlights' ? a.kind === 'highlight'
        : filter === 'underline' ? a.kind === 'underline'
        : !!a.note)
      && matchesFacets(a) && matchesQuery(a)
    )
    const map = new Map<string, Annotation[]>()
    for (const a of visible) {
      let label = 'Other'
      try {
        const r = view.resolveNavigation(a.cfi)
        if (r?.index != null) label = indexLabel.get(r.index) ?? 'Other'
      } catch { /* keep Other */ }
      const list = map.get(label)
      if (list) list.push(a)
      else map.set(label, [a])
    }
    return [...map.entries()]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, annotations, filter, query, styleFacet, colorFacet])

  // scroll the note nearest the current reading position into view when the
  // tab opens (Readest BooknoteView behavior)
  useEffect(() => {
    if (!active) return
    const list = listRef.current
    if (!list) return
    const t = window.setTimeout(() => {
      let target: Annotation | null = null
      if (currentCfi) {
        try {
          const idx = view.resolveNavigation(currentCfi)?.index
          if (idx != null) {
            target = annotations.find(a => {
              try { return view.resolveNavigation(a.cfi)?.index === idx } catch { return false }
            }) ?? null
          }
        } catch { /* fall through to first */ }
      }
      const el = target
        ? list.querySelector<HTMLElement>(`[data-ann-id="${target.id}"]`)
        : null
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 80)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const toggleFacet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, value: string) => {
    setter(prev => {
      const next = new Set(prev)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  }

  // annotation order for browse mode: by section index, then CFI
  const browseCfis = useMemo(() => {
    return annotations
      .map(a => ({
        a,
        idx: (() => { try { return view.resolveNavigation(a.cfi)?.index ?? -1 } catch { return -1 } })(),
      }))
      .sort((x, y) => x.idx - y.idx || (x.a.cfi < y.a.cfi ? -1 : 1))
      .map(x => x.a.cfi)
  }, [view, annotations])

  const doExport = async (format: 'json' | 'csv' | 'md') => {
    setExportOpen(false)
    setExporting(true)
    setExportError(null)
    try {
      await exportBookNotebook(bookId, format)
      setExported(true)
      window.setTimeout(() => setExported(false), 2000)
    } catch (err) {
      console.error('Export failed', err)
      setExportError(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  if (loading) return <p className="sidebar-empty">Loading notes…</p>

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'highlights', label: 'Highlights' },
    { id: 'underline', label: 'Underlines' },
    { id: 'notes', label: 'With notes' },
  ]

  const saveNewNote = () => {
    const content = draftNote.trim()
    if (content) onAddNote(content)
    setDraftNote('')
    setAddingNote(false)
  }

  return (
    <div className="notebook">
      <div className="notebook-actions">
        <button className="chip" onClick={() => setAddingNote(v => !v)}>
          {addingNote ? 'Cancel' : <><Plus size={12} /> Journal</>}
        </button>
        <div className="chip-dropdown" ref={exportRef}>
          <button className="chip" onClick={() => setExportOpen(v => !v)} disabled={exporting}>
            {exported ? 'Exported ✓' : exporting ? 'Exporting…' : <><Download size={12} /> Export</>}
          </button>
          {exportOpen && (
            <div className="chip-menu">
              <button onClick={() => void doExport('json')}>Readwise JSON</button>
              <button onClick={() => void doExport('csv')}>CSV</button>
              <button onClick={() => void doExport('md')}>Markdown</button>
            </div>
          )}
        </div>
        {exportError && <span className="export-error" role="alert">{exportError}</span>}
      </div>

      {addingNote && (
        <div className="journal-compose">
          <textarea
            autoFocus
            rows={3}
            value={draftNote}
            placeholder="A thought about this book…"
            onChange={e => setDraftNote(e.target.value)}
          />
          <div className="note-editor-actions">
            <button className="btn ghost small" onClick={() => { setAddingNote(false); setDraftNote('') }}>Cancel</button>
            <button className="btn primary small" onClick={saveNewNote}>Save</button>
          </div>
        </div>
      )}

      {notes.length > 0 && (
        <>
          <h4 className="notebook-section-title">Journal</h4>
          <ul className="journal-list">
            {notes.map(n => (
              <li key={n.id} className="journal-item">
                <span className="journal-date">{fmtDate(n.updated_at)}</span>
                {editingNoteId === n.id ? (
                  <NoteEditor
                    initial={n.content}
                    onSave={text => { onUpdateNote(n.id, text.trim() ? text : n.content); setEditingNoteId(null) }}
                    onCancel={() => setEditingNoteId(null)}
                  />
                ) : (
                  <>
                    <p className="journal-content">{n.content}</p>
                    <div className="journal-actions">
                      <button className="chip" onClick={() => setEditingNoteId(n.id)}>Edit</button>
                      <button className="chip" onClick={() => onRemoveNote(n.id)}>Delete</button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="notebook-filters">
        {filters.map(f => (
          <button key={f.id}
            className={`chip${filter === f.id ? ' active' : ''}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <p className="notebook-summary" aria-live="polite">
        {annotations.length} highlight{annotations.length === 1 ? '' : 's'}
        {notes.length > 0 ? ` · ${notes.length} journal ${notes.length === 1 ? 'note' : 'notes'}` : null}
        {(query || styleFacet.size || colorFacet.size) ? (
          <> · showing {groups.reduce((n, [, anns]) => n + anns.length, 0)}</>
        ) : null}
      </p>

      <div className="notebook-search">
        <Search size={13} />
        <input
          type="search"
          placeholder="Search highlights and notes…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        {query && (
          <button className="notebook-search-clear" onClick={() => setQuery('')} title="Clear search"><X size={12} /></button>
        )}
      </div>

      {(() => {
        const styles: StyleFacet[] = ['highlight', 'underline', 'squiggly']
        const colors = [...new Set(annotations.map(a => a.color ?? 'yellow'))]
        const hasFacets = styleFacet.size > 0 || colorFacet.size > 0
        if (styles.length < 2 && colors.length < 2 && !hasFacets) return null
        return (
          <div className="notebook-facets">
            {styles.length >= 2 && (
              <div className="notebook-facet-row">
                {styles.map(s => (
                  <button
                    key={s}
                    className={`facet-chip${styleFacet.has(s) ? ' excluded' : ''}`}
                    onClick={() => toggleFacet(setStyleFacet as React.Dispatch<React.SetStateAction<Set<string>>>, s)}
                    title={`${styleFacet.has(s) ? 'Show' : 'Hide'} ${s}`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            {colors.length >= 2 && (
              <div className="notebook-facet-row">
                {colors.map(c => (
                  <button
                    key={c}
                    className={`facet-dot${colorFacet.has(c) ? ' excluded' : ''}`}
                    style={{ background: highlightColorHex(c) }}
                    onClick={() => toggleFacet(setColorFacet, c)}
                    title={`${colorFacet.has(c) ? 'Show' : 'Hide'} ${c}`}
                  />
                ))}
              </div>
            )}
            {hasFacets && (
              <button className="facet-reset" onClick={() => { setStyleFacet(new Set()); setColorFacet(new Set()) }}>
                <RefreshCcw size={11} /> Reset
              </button>
            )}
          </div>
        )
      })()}

      <div className="notebook-list" ref={listRef}>
        {!groups.length && !notes.length && (
          <p className="sidebar-empty">
            No notes yet. Select text in the book to highlight it, add a note,
            or write a journal entry above.
          </p>
        )}
        {!groups.length && notes.length > 0 && (
          <p className="sidebar-empty">No annotations match.</p>
        )}
        {groups.map(([label, anns]) => (
          <div key={label} className="chapter-group">
            <h5 className="chapter-group-title">{label}</h5>
            <ul className="annotation-list">
              {anns.map(a => (
                <li key={a.id} className="annotation-item" data-ann-id={a.id}>
                  <button className="annotation-open" onClick={() => onOpen(a)}>
                    <span className="annotation-kind"
                      style={a.kind === 'highlight'
                        ? { background: highlightColorHex(a.color) }
                        : a.style === 'squiggly'
                          ? { borderBottom: `2px solid ${highlightColorHex(a.color)}`, background: 'transparent' }
                          : undefined}
                    >
                      {a.kind === 'highlight' ? 'H' : a.style === 'squiggly' ? 'S' : 'U'}
                    </span>
                    <span className="annotation-excerpt">{a.excerpt?.trim() || 'Untagged selection'}</span>
                  </button>
                  {editingId === a.id ? (
                    <NoteEditor
                      initial={a.note ?? ''}
                      onSave={note => { onNote(a, note.trim() ? note : null); setEditingId(null) }}
                      onCancel={() => setEditingId(null)}
                    />
                  ) : (
                    <div className="annotation-meta">
                      <span className="annotation-date" title={fmtDate(a.updated_at)}>
                        {fmtRelative(a.updated_at)}
                      </span>
                      {a.note
                        ? <button className="annotation-note" onClick={() => setEditingId(a.id)} title={a.note}>
                          {a.note}
                        </button>
                        : <button className="annotation-add-note" onClick={() => setEditingId(a.id)}>
                          Add note
                        </button>}
                      <span className="annotation-row-actions">
                        {a.excerpt && (
                          <button className="annotation-copy" title="Copy text"
                            onClick={() => void navigator.clipboard.writeText(a.excerpt!.trim())}>
                            <Copy size={12} />
                          </button>
                        )}
                        {onBrowse && (
                          <button className="annotation-browse" title="Browse from here"
                            onClick={() => onBrowse(browseCfis, a.cfi)}>
                            <Play size={12} />
                          </button>
                        )}
                        <button className="annotation-delete" title="Delete" aria-label="Delete annotation"
                          onClick={() => onRemove(a)}><X size={13} /></button>
                      </span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  )
})
