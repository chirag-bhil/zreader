import { useMemo } from 'react'
import { X } from 'lucide-react'
import type { Book } from '../types'
import { useEscapeToClose } from '../lib/useEscapeToClose'
import { formatBytes } from '../lib/format'

interface Props {
  books: Book[]
  onClose: () => void
}

export function StorageDialog({ books, onClose }: Props) {
  useEscapeToClose(onClose)
  const sorted = useMemo(() => [...books].sort((a, b) => b.size - a.size), [books])
  const max = sorted[0]?.size ?? 1
  const total = sorted.reduce((s, b) => s + b.size, 0)

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog dialog-small" role="dialog" aria-modal="true" aria-label="Storage" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>Storage</h2>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="dialog-body">
          <p className="storage-total">
            {sorted.length} {sorted.length === 1 ? 'book' : 'books'} · {formatBytes(total)} total
          </p>
          <ul className="storage-list">
            {sorted.map(b => (
              <li key={b.id} className="storage-item">
                <div className="storage-row">
                  <span className="storage-name" title={b.title}>{b.title}</span>
                  <span className="storage-size">{formatBytes(b.size)}</span>
                </div>
                <div className="storage-bar">
                  <div className="storage-bar-fill" style={{ width: `${(b.size / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
