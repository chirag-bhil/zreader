import { useRef, useState } from 'react'
import { X, FolderOpen, Loader2, Download, Check, RotateCcw } from 'lucide-react'
import { listWebdav, importWebdav, type WebdavFile } from '../api'
import type { Book } from '../types'
import { useEscapeToClose } from '../lib/useEscapeToClose'
import { formatBytes as fmtSize } from '../lib/format'

interface Props {
  onClose: () => void
  onImported: (book: Book) => void
}

export function WebdavDialog({ onClose, onImported }: Props) {
  useEscapeToClose(onClose)
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [files, setFiles] = useState<WebdavFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Record<string, 'busy' | 'done' | 'error'>>({})
  // synchronous mirror of `busy` for the re-entrancy guard
  const busyRef = useRef<Record<string, 'busy' | 'done' | 'error'>>({})
  busyRef.current = busy

  const load = async () => {
    const u = url.trim()
    if (!u) return
    setLoading(true)
    setError(null)
    setFiles(null)
    setBusy({})
    try {
      setFiles(await listWebdav(u, username.trim(), password))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not list folder')
    } finally {
      setLoading(false)
    }
  }

  const importOne = async (file: WebdavFile) => {
    const state = busyRef.current[file.href]
    if (state === 'busy' || state === 'done') return
    setBusy(prev => ({ ...prev, [file.href]: 'busy' }))
    setError(null)
    try {
      const book = await importWebdav(file, username.trim(), password)
      setBusy(prev => ({ ...prev, [file.href]: 'done' }))
      onImported(book)
    } catch (err) {
      // 'error' (not 'busy'): the row shows a retryable state instead of a
      // forever-spinning button
      setBusy(prev => ({ ...prev, [file.href]: 'error' }))
      setError(`${file.name}: ${err instanceof Error ? err.message : 'Import failed'}`)
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog dialog-small" role="dialog" aria-modal="true" aria-label="WebDAV and cloud folder" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>WebDAV / cloud folder</h2>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="dialog-body opds-body">
          <div className="opds-url-row">
            <input
              className="opds-url"
              value={url}
              placeholder="https://…/books/ (WebDAV folder URL)"
              onChange={e => setUrl(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void load() }}
            />
          </div>
          <div className="webdav-creds">
            <input
              className="opds-url"
              value={username}
              placeholder="Username (optional)"
              autoComplete="off"
              onChange={e => setUsername(e.target.value)}
            />
            <input
              className="opds-url"
              type="password"
              value={password}
              placeholder="Password (optional)"
              autoComplete="off"
              onChange={e => setPassword(e.target.value)}
            />
          </div>
          <button className="btn primary" onClick={() => void load()} disabled={loading || !url.trim()}>
            {loading ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />}
            {loading ? 'Listing…' : 'List books'}
          </button>
          {error && <p className="error-text">{error}</p>}
          {files && (
            <>
              <span className="opds-count">{files.length} book{files.length === 1 ? '' : 's'} found</span>
              <ul className="opds-list">
                {files.map(file => (
                  <li key={file.href} className={`opds-entry${busy[file.href] === 'done' ? ' imported' : ''}`}>
                    <button className="opds-entry-main" onClick={() => void importOne(file)} title={`Import ${file.name}`}>
                      <span className="opds-entry-title">{file.name}</span>
                      {file.size > 0 && <span className="opds-entry-author">{fmtSize(file.size)}</span>}
                    </button>
                    <button
                      className="book-action row-action"
                      onClick={() => void importOne(file)}
                      disabled={busy[file.href] === 'busy' || busy[file.href] === 'done'}
                      title={busy[file.href] === 'error' ? 'Retry import' : 'Import this book'}
                      aria-label={`Import ${file.name}`}
                    >
                      {busy[file.href] === 'busy'
                        ? <Loader2 size={13} className="spin" />
                        : busy[file.href] === 'done'
                          ? <Check size={13} />
                          : busy[file.href] === 'error'
                            ? <RotateCcw size={13} />
                            : <Download size={13} />}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="theme-note">
            Point at any WebDAV folder (Nextcloud, Syncthing, a NAS…) and pull
            EPUB/TXT books into your library. Credentials are sent only to the
            server for that request — never stored.
          </p>
        </div>
      </div>
    </div>
  )
}
