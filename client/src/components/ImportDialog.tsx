import { useRef, useState } from 'react'
import { X, PackageOpen, NotebookPen, Loader2, Check, AlertTriangle, FileArchive, FileJson, Globe } from 'lucide-react'
import { importFromUrl, importReadestAnnotations, importReadestBackup, type ReadestImportReport } from '../api'
import type { Book } from '../types'
import { useEscapeToClose } from '../lib/useEscapeToClose'

interface Props {
  books: Book[]
  onClose: () => void
  onImported: () => void
}

function Report({ report }: { report: ReadestImportReport }) {
  return (
    <div className="import-report">
      <p className="import-report-ok">
        <Check size={15} /> Imported {report.imported} book{report.imported === 1 ? '' : 's'}
        {report.progress > 0 && ` · ${report.progress} reading position${report.progress === 1 ? '' : 's'}`}
        {report.tags > 0 && ` · ${report.tags} tag${report.tags === 1 ? '' : 's'}`}
      </p>
      <p className="import-report-ok">
        <NotebookPen size={15} /> {report.annotations} highlight{report.annotations === 1 ? '' : 's'} · {report.bookmarks} bookmark{report.bookmarks === 1 ? '' : 's'}
      </p>
      {report.skipped.length > 0 && (
        <div className="import-report-skipped">
          <p><AlertTriangle size={15} /> Skipped {report.skipped.length} of {report.imported + report.skipped.length} books (the zip contains {report.zipBookFileCount} book file{report.zipBookFileCount === 1 ? '' : 's'}):</p>
          <ul>
            {report.skipped.slice(0, 12).map((s, i) => (
              <li key={i}>
                {s.title} — {s.reason}
                {s.candidates?.length ? (
                  <span className="import-report-cands"> {s.candidates.join(' · ')}</span>
                ) : null}
              </li>
            ))}
            {report.skipped.length > 12 && <li>…and {report.skipped.length - 12} more</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

export function ImportDialog({ books, onClose, onImported }: Props) {
  useEscapeToClose(onClose)
  const backupInput = useRef<HTMLInputElement>(null)
  const notesInput = useRef<HTMLInputElement>(null)
  const [backupFile, setBackupFile] = useState<File | null>(null)
  const [notesFile, setNotesFile] = useState<File | null>(null)
  const [targetBookId, setTargetBookId] = useState('')
  const [busy, setBusy] = useState<'backup' | 'notes' | 'url' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [report, setReport] = useState<ReadestImportReport | null>(null)
  const [url, setUrl] = useState('')

  const runUrl = async () => {
    const u = url.trim()
    if (!u) return
    setBusy('url')
    setError(null)
    setReport(null)
    try {
      await importFromUrl(u)
      onImported()
      setUrl('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setBusy(null)
    }
  }

  const runBackup = async () => {
    if (!backupFile) return
    setBusy('backup')
    setError(null)
    setReport(null)
    try {
      setReport(await importReadestBackup(backupFile))
      onImported()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setBusy(null)
    }
  }

  const runNotes = async () => {
    if (!notesFile || !targetBookId) return
    setBusy('notes')
    setError(null)
    setReport(null)
    try {
      setReport(await importReadestAnnotations(targetBookId, notesFile))
      onImported()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={e => e.stopPropagation()}>
        <header className="modal-header">
          <h2>Import from Readest</h2>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="modal-body import-body">
          <p className="theme-note">
            Bring books, covers, reading positions, tags, highlights and bookmarks over from a Readest export —
            nothing is lost.
          </p>

          {error && <p className="connect-error" role="alert">{error}</p>}

          <section className="import-section">
            <h3><PackageOpen size={15} /> Library backup (.zip)</h3>
            <p className="theme-note">
              The full backup Readest produces via Library → Backup &amp; Restore
              (<code>readest-backup-*.zip</code>). EPUB and TXT books import with everything;
              PDF/MOBI/AZW3/CBZ/FB2 are reported as skipped (zreader is an EPUB reader).
            </p>
            <div className="import-row">
              <button className="btn ghost" onClick={() => backupInput.current?.click()} disabled={busy !== null}>
                <FileArchive size={15} /> {backupFile ? backupFile.name : 'Choose backup file…'}
              </button>
              <input
                ref={backupInput}
                type="file" accept=".zip,application/zip"
                hidden
                onChange={e => setBackupFile(e.target.files?.[0] ?? null)}
              />
              <button
                className="btn primary"
                onClick={() => void runBackup()}
                disabled={!backupFile || busy !== null}
              >
                {busy === 'backup' ? <Loader2 size={15} className="spin" /> : 'Import library'}
              </button>
            </div>
          </section>

          <section className="import-section">
            <h3><NotebookPen size={15} /> Book annotations (.json)</h3>
            <p className="theme-note">
              The per-book export from Readest's reader menu
              (<code>*-annotations.json</code>). Pick the matching zreader book —
              annotations attach by CFI, so use the same EPUB edition when possible.
            </p>
            <div className="import-row">
              <select
                className="import-book-pick"
                value={targetBookId}
                onChange={e => setTargetBookId(e.target.value)}
              >
                <option value="">— choose the book —</option>
                {books.map(b => (
                  <option key={b.id} value={b.id}>{b.title}{b.author ? ` — ${b.author}` : ''}</option>
                ))}
              </select>
            </div>
            <div className="import-row">
              <button className="btn ghost" onClick={() => notesInput.current?.click()} disabled={busy !== null}>
                <FileJson size={15} /> {notesFile ? notesFile.name : 'Choose annotations file…'}
              </button>
              <input
                ref={notesInput}
                type="file" accept=".json,application/json"
                hidden
                onChange={e => setNotesFile(e.target.files?.[0] ?? null)}
              />
              <button
                className="btn primary"
                onClick={() => void runNotes()}
                disabled={!notesFile || !targetBookId || busy !== null}
              >
                {busy === 'notes' ? <Loader2 size={15} className="spin" /> : 'Import annotations'}
              </button>
            </div>
          </section>

          <section className="import-section">
            <h3><Globe size={15} /> Book from URL</h3>
            <p className="theme-note">
              Download an EPUB directly from a link (private addresses are refused).
            </p>
            <div className="import-row">
              <input
                className="import-book-pick"
                type="url"
                placeholder="https://example.com/book.epub"
                value={url}
                onChange={e => setUrl(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') void runUrl() }}
                disabled={busy !== null}
              />
              <button
                className="btn primary"
                onClick={() => void runUrl()}
                disabled={!url.trim() || busy !== null}
              >
                {busy === 'url' ? <Loader2 size={15} className="spin" /> : 'Import book'}
              </button>
            </div>
          </section>

          {report && <Report report={report} />}
        </div>
      </div>
    </div>
  )
}
