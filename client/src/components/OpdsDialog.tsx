import { useRef, useState } from 'react'
import { X, Rss, Loader2, Download, Check, RotateCcw } from 'lucide-react'
import { fetchOpds, importOpds, type OpdsEntry } from '../api'
import type { Book } from '../types'
import { useEscapeToClose } from '../lib/useEscapeToClose'

interface Props {
  onClose: () => void
  onImported: (book: Book) => void
}

export function OpdsDialog({ onClose, onImported }: Props) {
  useEscapeToClose(onClose)
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [title, setTitle] = useState<string | null>(null)
  const [entries, setEntries] = useState<OpdsEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Record<string, 'busy' | 'done' | 'error'>>({})
  const [importingAll, setImportingAll] = useState(false)
  // mirror of `busy` read synchronously by the import guards so two rapid
  // clicks / a double "Import all" can't import the same entry twice
  const busyRef = useRef<Record<string, 'busy' | 'done' | 'error'>>({})
  busyRef.current = busy
  const [saved, setSaved] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('zreader.opdsCatalogs')
      const list = raw ? JSON.parse(raw) as unknown : []
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })

  const persist = (list: string[]) => {
    setSaved(list)
    try {
      localStorage.setItem('zreader.opdsCatalogs', JSON.stringify(list.slice(0, 12)))
    } catch { /* storage full — the list just won't persist */ }
  }

  const saveCurrent = () => {
    const u = url.trim()
    if (!u || saved.includes(u)) return
    persist([u, ...saved])
  }

  const forget = (u: string) => {
    persist(saved.filter(x => x !== u))
    if (url === u) setUrl('')
  }

  const load = async () => {
    const u = url.trim()
    if (!u) return
    setLoading(true)
    setError(null)
    setTitle(null)
    setEntries(null)
    setBusy({})
    try {
      const feed = await fetchOpds(u)
      setTitle(feed.title || 'Catalog')
      setEntries(feed.entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load catalog')
    } finally {
      setLoading(false)
    }
  }

  const importOne = async (entry: OpdsEntry) => {
    const state = busyRef.current[entry.id]
    if (state === 'busy' || state === 'done') return
    setBusy(prev => ({ ...prev, [entry.id]: 'busy' }))
    setError(null)
    try {
      const book = await importOpds(entry)
      setBusy(prev => ({ ...prev, [entry.id]: 'done' }))
      onImported(book)
    } catch (err) {
      // 'error' (not 'busy'): the row must show a retryable state — a
      // forever-spinning row also blocks "Import all" from retrying
      setBusy(prev => ({ ...prev, [entry.id]: 'error' }))
      setError(`${entry.title}: ${err instanceof Error ? err.message : 'Import failed'}`)
    }
  }

  const importAll = async () => {
    if (!entries || importingAll) return
    setImportingAll(true)
    try {
      for (const entry of entries) {
        if (busyRef.current[entry.id] === 'busy' || busyRef.current[entry.id] === 'done') continue
        await importOne(entry)
      }
    } finally {
      setImportingAll(false)
    }
  }

  const doneCount = Object.values(busy).filter(v => v === 'done').length

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog dialog-small" role="dialog" aria-modal="true" aria-label="OPDS catalog" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>OPDS catalog</h2>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="dialog-body opds-body">
          <div className="opds-url-row">
            <input
              className="opds-url"
              value={url}
              placeholder="https://…/catalog.xml (OPDS 1.x or 2)"
              onChange={e => setUrl(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void load() }}
            />
            <button className="btn primary" onClick={() => void load()} disabled={loading || !url.trim()}>
              {loading ? <Loader2 size={14} className="spin" /> : <Rss size={14} />}
              Load
            </button>
          </div>
          {saved.length > 0 && (
            <ul className="opds-saved">
              {saved.map(u => (
                <li key={u}>
                  <button className="opds-saved-load" onClick={() => { setUrl(u); void load() }} title={u}>
                    {u.replace(/^https?:\/\//, '').slice(0, 48)}
                  </button>
                  <button
                    className="opds-saved-x" title={`Forget ${u}`} aria-label={`Forget ${u}`}
                    onClick={() => forget(u)}
                  ><X size={11} /></button>
                </li>
              ))}
            </ul>
          )}
          {url.trim() && !saved.includes(url.trim()) && (
            <button className="btn ghost small opds-save" onClick={saveCurrent}>Save this catalog</button>
          )}
          {error && <p className="error-text">{error}</p>}
          {loading && <p className="aids-empty">Fetching catalog…</p>}
          {entries && (
            <>
              <div className="opds-head">
                <span className="opds-feed-title">{title}</span>
                <span className="opds-count">{entries.length} book{entries.length === 1 ? '' : 's'}</span>
                <button className="btn ghost small" onClick={() => void importAll()} disabled={importingAll}>
                  {importingAll ? 'Importing…' : 'Import all'}
                </button>
              </div>
              <ul className="opds-list">
                {entries.map(entry => (
                  <li key={entry.id} className={`opds-entry${busy[entry.id] === 'done' ? ' imported' : ''}`}>
                    <button className="opds-entry-main" onClick={() => void importOne(entry)} title={`Import ${entry.title}`}>
                      <span className="opds-entry-title">{entry.title}</span>
                      {entry.author && <span className="opds-entry-author">{entry.author}</span>}
                    </button>
                    <button
                      className="book-action row-action"
                      onClick={() => void importOne(entry)}
                      disabled={busy[entry.id] === 'busy' || busy[entry.id] === 'done'}
                      title={busy[entry.id] === 'error' ? 'Retry import' : 'Import this book'}
                      aria-label={`Import ${entry.title}`}
                    >
                      {busy[entry.id] === 'busy'
                        ? <Loader2 size={13} className="spin" />
                        : busy[entry.id] === 'done'
                          ? <Check size={13} />
                          : busy[entry.id] === 'error'
                            ? <RotateCcw size={13} />
                            : <Download size={13} />}
                    </button>
                  </li>
                ))}
              </ul>
              {doneCount > 0 && (
                <p className="backup-done">Imported {doneCount} book{doneCount === 1 ? '' : 's'} — now in your library.</p>
              )}
            </>
          )}
          <p className="theme-note">
            Connect any OPDS 1.x/2 catalog (Calibre-Web, feedbooks, standard
            ebook sites) and pull books straight into your library. Downloads
            go through the server.
          </p>
        </div>
      </div>
    </div>
  )
}
