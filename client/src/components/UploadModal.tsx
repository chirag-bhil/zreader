import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, BookOpen, Check, Loader2, Plus, Trash2, X } from 'lucide-react'
import { makeBook } from 'foliate-js/view.js'
import { checkDuplicateBook, uploadBook } from '../api'
import type { Book } from '../types'
import { isSupportedBookFile, summarizeUploadQueue, type UploadQueueItem, type UploadQueueStatus } from '../lib/uploadQueue'
import { formatBytes } from '../lib/format'
import { useEscapeToClose } from '../lib/useEscapeToClose'

interface Props {
  onClose: () => void
  onAdded: (books: Book[]) => void
  initialFiles?: File[]
}

function PreviewCover({ cover }: { cover: Blob | null }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!cover) {
      setUrl(null)
      return
    }
    const u = URL.createObjectURL(cover)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [cover])
  if (!url) return null
  return <img className="preview-cover" src={url} alt="" />
}

type MetaValue = { title: string; author: string; cover: Blob | null }

function pickLocale(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const obj = value as Record<string, string>
    const key = Object.keys(obj)[0]
    return key ? obj[key] : ''
  }
  if (Array.isArray(value)) return value.map(pickLocale).join(', ')
  return ''
}

async function parseFile(file: File): Promise<MetaValue> {
  if (file.name.toLowerCase().endsWith('.txt')) {
    const title = file.name.replace(/\.txt$/i, '')
    return { title, author: '', cover: null }
  }
  const book = await makeBook(file)
  const title = pickLocale(book.metadata?.title) || file.name
  const author = pickLocale(book.metadata?.author)
  const cover = (await book.getCover?.()) ?? null
  return { title, author, cover }
}

function statusLabel(status: UploadQueueStatus): string {
  if (status === 'parsing') return 'Reading metadata…'
  if (status === 'ready') return 'Ready'
  if (status === 'uploading') return 'Uploading…'
  if (status === 'done') return 'Added'
  if (status === 'error') return 'Needs attention'
  return 'Waiting'
}

export function UploadModal({ onClose, onAdded, initialFiles = [] }: Props) {
  const [queue, setQueue] = useState<UploadQueueItem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Escape must not dismiss the modal mid-upload, matching the guarded
  // backdrop and disabled close button
  useEscapeToClose(onClose, !busy)
  const inputRef = useRef<HTMLInputElement>(null)
  const nextId = useRef(0)
  const parseChain = useRef(Promise.resolve())
  const initialFilesAdded = useRef(false)

  const setItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    setQueue(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item))
  }, [])

  const parseItem = useCallback(async (item: UploadQueueItem) => {
    setItem(item.id, { status: 'parsing', error: undefined })
    try {
      const meta = await parseFile(item.file)
      setItem(item.id, { status: 'ready', meta })
    } catch (err) {
      setItem(item.id, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Could not parse this file',
      })
      return
    }
    // duplicate check is best-effort: it must never block or fail the add
    try {
      const duplicate = await checkDuplicateBook(item.file)
      if (duplicate) setItem(item.id, { duplicate, addAnyway: false })
    } catch { /* no match info — behave as before */ }
  }, [setItem])

  const addFiles = useCallback((files: FileList | File[]) => {
    const selected = Array.from(files)
    const supported = selected.filter(isSupportedBookFile)
    const skipped = selected.length - supported.length
    if (skipped > 0) {
      setError(`${skipped} unsupported file${skipped === 1 ? '' : 's'} skipped. Choose EPUB or TXT files.`)
    } else if (supported.length > 0) {
      setError(null)
    }
    if (!supported.length) return

    const additions = supported.map(file => ({
      id: `upload-${nextId.current++}`,
      file,
      meta: null,
      status: 'queued' as const,
    }))
    setQueue(prev => [...prev, ...additions])
    for (const item of additions) {
      parseChain.current = parseChain.current.then(() => parseItem(item))
    }
  }, [parseItem])

  useEffect(() => {
    if (initialFilesAdded.current || !initialFiles.length) return
    initialFilesAdded.current = true
    addFiles(initialFiles)
  }, [addFiles, initialFiles])

  const removeItem = useCallback((id: string) => {
    if (busy) return
    setQueue(prev => prev.filter(item => item.id !== id))
  }, [busy])

  const upload = useCallback(async () => {
    const ready = queue.filter(item => item.status === 'ready' && item.meta
      && (!item.duplicate || item.addAnyway))
    if (!ready.length || busy) return
    setBusy(true)
    setError(null)
    const added: Book[] = []

    for (const item of ready) {
      setItem(item.id, { status: 'uploading', error: undefined })
      try {
        const form = new FormData()
        form.append('file', item.file)
        form.append('title', item.meta!.title)
        form.append('author', item.meta!.author)
        if (item.meta!.cover) form.append('cover', item.meta!.cover, 'cover')
        added.push(await uploadBook(form))
        setItem(item.id, { status: 'done' })
      } catch (err) {
        setItem(item.id, {
          status: 'error',
          error: err instanceof Error ? err.message : 'Upload failed',
        })
      }
    }

    setBusy(false)
    if (added.length) onAdded(added)
    const failed = ready.length - added.length
    if (failed === 0) onClose()
    else setError(`${added.length} added; ${failed} still need attention.`)
  }, [busy, onAdded, onClose, queue, setItem])

  const summary = summarizeUploadQueue(queue)
  // duplicates stay staged but are skipped unless the reader opts in
  const addable = queue.filter(item => item.status === 'ready' && item.meta
    && (!item.duplicate || item.addAnyway)).length
  const canUpload = addable > 0 && !busy
  const allDone = queue.length > 0 && summary.done === queue.length

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal upload-modal" role="dialog" aria-modal="true" aria-label="Add books" onClick={e => e.stopPropagation()}>
        <header className="modal-header">
          <div>
            <h2>Add books</h2>
            {queue.length > 0 && <span className="upload-summary">{summary.done} of {queue.length} added</span>}
          </div>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close" disabled={busy}><X size={16} /></button>
        </header>

        <div className="modal-body upload-modal-body">
          <input
            ref={inputRef}
            type="file"
            accept=".epub,.txt"
            multiple
            hidden
            onChange={e => {
              if (e.target.files) addFiles(e.target.files)
              e.target.value = ''
            }}
          />

          <button
            className="drop-zone"
            onClick={() => inputRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault()
              if (!busy) addFiles(e.dataTransfer.files)
            }}
            disabled={busy}
          >
            <Plus size={22} />
            <span>Choose EPUB or TXT files</span>
            <span className="hint">You can select multiple books or add more below</span>
          </button>

          {queue.length > 0 && (
            <div className="upload-queue" aria-live="polite">
              {queue.map(item => (
                <div className={`upload-queue-item upload-queue-${item.status}`} key={item.id}>
                  {item.meta?.cover ? <PreviewCover cover={item.meta.cover} /> : <div className="upload-queue-cover" aria-hidden><BookOpen size={20} /></div>}
                  <div className="upload-queue-info">
                    <strong title={item.meta?.title ?? item.file.name}>{item.meta?.title ?? item.file.name}</strong>
                    <span>{item.meta?.author || 'Unknown author'} · {formatBytes(item.file.size)}</span>
                    {item.duplicate && item.status === 'ready' && (
                      <span className="upload-queue-dup">
                        <AlertTriangle size={13} />
                        <span>Already in library as “{item.duplicate.title}”</span>
                        <button
                          className={`chip${item.addAnyway ? ' active' : ''}`}
                          onClick={() => setItem(item.id, { addAnyway: !item.addAnyway })}
                          aria-pressed={item.addAnyway}
                          title={item.addAnyway ? 'Click to skip this duplicate' : 'Add a second copy anyway'}
                        >
                          {item.addAnyway ? 'Will add anyway' : 'Add anyway'}
                        </button>
                      </span>
                    )}
                    <span className="upload-queue-status">
                      {item.status === 'parsing' || item.status === 'uploading' ? <Loader2 size={13} className="spin" /> : item.status === 'done' ? <Check size={13} /> : item.status === 'error' ? <AlertCircle size={13} /> : null}
                      {item.error || statusLabel(item.status)}
                    </span>
                  </div>
                  {!busy && item.status !== 'done' && (
                    <button className="icon-btn upload-queue-remove" onClick={() => removeItem(item.id)} title="Remove from queue" aria-label={`Remove ${item.file.name}`}>
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {error && <div className="error-text">{error}</div>}
        </div>

        <footer className="modal-footer">
          <button className="btn ghost" onClick={onClose} disabled={busy}>{allDone ? 'Done' : 'Cancel'}</button>
          <button className="btn primary" disabled={!canUpload} onClick={() => void upload()}>
            {busy
              ? `Adding ${summary.uploading ? 'book' : 'books'}…`
              : addable > 0
                ? `Add ${addable} ${addable === 1 ? 'book' : 'books'}`
                : 'Already in library'}
          </button>
        </footer>
      </div>
    </div>
  )
}
