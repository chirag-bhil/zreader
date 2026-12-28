import { useState } from 'react'
import { X, Plus, Check } from 'lucide-react'
import type { Book, BookStatus, Collection, Tag } from '../types'
import { addAndToggleTag, shareBookLink } from '../lib/bookActions'

interface Props {
  book: Book
  /** true when this book has a cached offline copy */
  offlineCached?: boolean
  collections: Collection[]
  tags: Tag[]
  onOpen: () => void
  onSetStatus: (s: BookStatus | null) => void
  onToggleCollection: (id: string) => void
  onToggleTag: (id: string) => void
  onCreateTag: (name: string) => Promise<Tag | null>
  onManageCollections: () => void
  onToggleFavorite: () => void
  onToggleOffline: () => void
  onDetails: () => void
  onSelect: () => void
  onDelete: () => void
  onClose: () => void
}

const STATUSES: { id: BookStatus; label: string }[] = [
  { id: 'unread', label: 'Not started' },
  { id: 'reading', label: 'Reading' },
  { id: 'paused', label: 'Paused' },
  { id: 'completed', label: 'Completed' },
]

// mobile equivalent of BookContextMenu: bottom sheet with the same actions
export function BookActionSheet({
  book, offlineCached, collections, tags,
  onOpen, onSetStatus, onToggleCollection, onToggleTag, onCreateTag,
  onManageCollections, onToggleFavorite, onToggleOffline, onDetails, onSelect, onDelete, onClose,
}: Props) {
  const [newTag, setNewTag] = useState('')

  const createAndToggleTag = async () => {
    if (await addAndToggleTag(newTag, onCreateTag, onToggleTag)) setNewTag('')
  }

  const row = (label: string, action: () => void, opts?: { danger?: boolean; checked?: boolean; active?: boolean }) => (
    <button className={`sheet-row${opts?.danger ? ' danger' : ''}${opts?.checked ? ' checked' : ''}`} onClick={() => { onClose(); action() }}>
      <span className="sheet-row-label">{label}</span>
      {opts?.checked && <Check size={15} className="sheet-row-check" />}
    </button>
  )

  const section = (title: string, children: React.ReactNode) => (
    <>
      <div className="sheet-section-title">{title}</div>
      {children}
    </>
  )

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="action-sheet" onClick={e => e.stopPropagation()}>
        <div className="sheet-handle" />
        <header className="sheet-header">
          <div className="sheet-title-wrap">
            <span className="sheet-book-title">{book.title}</span>
            {book.author && <span className="sheet-book-author">{book.author}</span>}
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>
        <div className="sheet-body">
          {row('Open book', onOpen)}
          {row('Book details', onDetails)}
          {row(offlineCached ? 'Remove offline copy' : 'Download for offline', onToggleOffline, { checked: offlineCached })}
          {row(book.favorite ? 'Remove from favorites' : 'Add to favorites', onToggleFavorite, { checked: book.favorite })}
          {row('Select', onSelect)}
          <div className="sheet-sep" />
          {section('Status', (
            <>
              {STATUSES.map(s => row(s.label, () => onSetStatus(s.id), { checked: book.status === s.id }))}
              {book.status && row('Clear status', () => onSetStatus(null))}
            </>
          ))}
          <div className="sheet-sep" />
          {section('Collections', (
            <>
              {collections.length === 0 && <div className="sheet-empty">No collections yet</div>}
              {collections.map(c => row(c.name, () => onToggleCollection(c.id), { checked: book.collections.includes(c.id) }))}
              <button className="sheet-row" onClick={() => { onClose(); onManageCollections() }}>
                <span className="sheet-row-label"><Plus size={13} /> New collection…</span>
              </button>
            </>
          ))}
          <div className="sheet-sep" />
          {section('Tags', (
            <>
              {tags.length === 0 && <div className="sheet-empty">No tags yet — type below to create one</div>}
              {tags.map(t => row(t.name, () => onToggleTag(t.id), { checked: book.tags.includes(t.id) }))}
              <div className="sheet-create">
                <input
                  value={newTag}
                  placeholder="New tag…"
                  onChange={e => setNewTag(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') void createAndToggleTag() }}
                />
                <button className="btn primary small" onClick={() => void createAndToggleTag()}>Add</button>
              </div>
            </>
          ))}
          <div className="sheet-sep" />
          {row('Share…', () => shareBookLink(book))}
          <div className="sheet-sep" />
          {row('Delete', onDelete, { danger: true })}
        </div>
      </div>
    </div>
  )
}
