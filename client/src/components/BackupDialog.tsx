import { useRef, useState } from 'react'
import { X, Download, Upload, Loader2 } from 'lucide-react'
import { downloadBackup, restoreBackup } from '../api'
import { useEscapeToClose } from '../lib/useEscapeToClose'
import { formatBytes } from '../lib/format'

interface Props {
  onClose: () => void
  onRestored: () => void
}

export function BackupDialog({ onClose, onRestored }: Props) {
  const [exporting, setExporting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  // a running backup/restore must not be dismissable — the work continues
  // server-side and the user would lose the progress/result feedback
  useEscapeToClose(onClose, !exporting && !restoring)
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const doExport = async () => {
    setExporting(true)
    setError(null)
    setDone(null)
    try {
      const blob = await downloadBackup()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `zreader-backup-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      URL.revokeObjectURL(url)
      setDone(`Backup downloaded (${formatBytes(blob.size)})`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed')
    } finally {
      setExporting(false)
    }
  }

  const doRestore = async (file: File) => {
    if (!confirm(
      'Restore this backup? Your current library (books, notes, highlights, settings) will be replaced by the backup contents.',
    )) return
    setRestoring(true)
    setError(null)
    setDone(null)
    try {
      const counts = await restoreBackup(file)
      setDone(`Restored: ${counts.books} books, ${counts.files} files, ${counts.covers} covers`)
      onRestored()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed')
    } finally {
      setRestoring(false)
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={() => { if (!exporting && !restoring) onClose() }}>
      <div className="dialog dialog-small" role="dialog" aria-modal="true" aria-label="Backup and restore" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>Backup &amp; restore</h2>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="dialog-body backup-body">
          <section className="backup-section">
            <h4>Export</h4>
            <p className="theme-note">
              Downloads a single archive with everything: books, covers,
              fonts, annotations, notes, chat history and settings.
            </p>
            <button className="btn primary" onClick={() => void doExport()} disabled={exporting}>
              {exporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
              {exporting ? 'Creating…' : 'Download backup'}
            </button>
          </section>
          <section className="backup-section">
            <h4>Restore</h4>
            <p className="theme-note">
              Picks a backup archive and replaces the current library with it.
              The data directory is swapped live; a failed restore rolls back
              automatically.
            </p>
            <input
              ref={inputRef}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void doRestore(f)
                e.target.value = ''
              }}
            />
            <button className="btn ghost" onClick={() => inputRef.current?.click()} disabled={restoring}>
              {restoring ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
              {restoring ? 'Restoring…' : 'Choose backup file…'}
            </button>
          </section>
          {done && <p className="backup-done">{done}</p>}
          {error && <p className="error-text">{error}</p>}
        </div>
      </div>
    </div>
  )
}
