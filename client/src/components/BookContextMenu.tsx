import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Plus } from 'lucide-react'
import type { Book, BookStatus, Collection, Tag } from '../types'
import { addAndToggleTag, shareBookLink } from '../lib/bookActions'

interface Props {
  x: number
  y: number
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

const PADDING = 8

export function BookContextMenu({
  x, y, book, offlineCached, collections, tags,
  onOpen, onSetStatus, onToggleCollection, onToggleTag, onCreateTag,
  onManageCollections, onToggleFavorite, onToggleOffline, onDetails, onSelect, onDelete, onClose,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<{ left: number; top: number; flipSub: boolean } | null>(null)
  const [newTag, setNewTag] = useState('')
  const [openSub, setOpenSub] = useState<string | null>(null)

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const fitsRight = x + width <= window.innerWidth - PADDING
    const left = Math.max(PADDING, fitsRight ? x : x - width)
    const fitsBelow = y + height <= window.innerHeight - PADDING
    const top = Math.max(PADDING, fitsBelow ? y : y - height)
    // submenus open to the right by default; flip them when the menu sits
    // close enough to the right edge that a ~190px panel would overflow
    const flipSub = left + width + 190 > window.innerWidth - PADDING
    setPlacement({ left, top, flipSub })
  }, [x, y])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const createAndToggleTag = async () => {
    if (await addAndToggleTag(newTag, onCreateTag, onToggleTag)) setNewTag('')
  }

  const item = (label: string, action: () => void, opts?: { danger?: boolean; check?: boolean }) => (
    <button
      type="button"
      role="menuitem"
      className={`ctx-item${opts?.danger ? ' ctx-danger' : ''}${opts?.check ? ' ctx-checked' : ''}`}
      onClick={() => { onClose(); action() }}
    >
      <span className="ctx-label">{label}</span>
      {opts?.check && <span className="ctx-check"><Check size={12} /></span>}
    </button>
  )

  const submenu = (
    title: string,
    children: React.ReactNode,
  ) => {
    const isOpen = openSub === title
    return (
      <li className={`ctx-group${isOpen ? ' ctx-open' : ''}`}>
        <button
          type="button"
          role="menuitem"
          className="ctx-item ctx-parent"
          aria-haspopup="true"
          aria-expanded={isOpen}
          onClick={() => setOpenSub(o => (o === title ? null : title))}
        >
          <span className="ctx-label">{title}</span>
          <span className="ctx-arrow"><ChevronRight size={12} /></span>
        </button>
        <ul className={`ctx-sub${placement?.flipSub ? ' ctx-sub-left' : ''}`} role="menu">
          {children}
        </ul>
      </li>
    )
  }

  return (
    <>
      <div className="ctx-backdrop" onMouseDown={onClose} />
      <div
        ref={menuRef}
        className="ctx-menu"
        style={{ left: placement?.left ?? x, top: placement?.top ?? y, visibility: placement ? 'visible' : 'hidden' }}
        role="menu"
      >
        {item('Open', onOpen)}
        {item('Select', onSelect, { check: false })}
        {submenu('Status', (
          <>
            {STATUSES.map(s => (
              <li key={s.id}>
                {item(s.label, () => onSetStatus(s.id), { check: book.status === s.id })}
              </li>
            ))}
            {book.status && (
              <li>{item('Clear status', () => onSetStatus(null))}</li>
            )}
          </>
        ))}
        {submenu('Add to collection', (
          <>
            {collections.length === 0 && (
              <li className="ctx-empty">No collections yet</li>
            )}
            {collections.map(c => (
              <li key={c.id}>
                {item(c.name, () => onToggleCollection(c.id), { check: book.collections.includes(c.id) })}
              </li>
            ))}
            <li>
              <button className="ctx-item" onClick={() => { onClose(); onManageCollections() }}>
                <span className="ctx-label"><Plus size={12} /> New collection…</span>
              </button>
            </li>
          </>
        ))}
        {submenu('Add tag', (
          <>
            {tags.length === 0 && (
              <li className="ctx-empty">No tags yet — type below to create one</li>
            )}
            {tags.map(t => (
              <li key={t.id}>
                {item(t.name, () => onToggleTag(t.id), { check: book.tags.includes(t.id) })}
              </li>
            ))}
            <li className="ctx-create">
              <input
                value={newTag}
                placeholder="New tag…"
                onChange={e => setNewTag(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') void createAndToggleTag()
                }}
              />
              <button className="btn primary small" onClick={() => void createAndToggleTag()}>Add</button>
            </li>
          </>
        ))}
        <li className="ctx-sep" />
        {item(book.favorite ? 'Remove from favorites' : 'Add to favorites', onToggleFavorite, { check: book.favorite })}
        {item(offlineCached ? 'Remove offline copy' : 'Download for offline', onToggleOffline, { check: offlineCached })}
        {item('Share…', () => shareBookLink(book))}
        {item('Book details', onDetails)}
        <li className="ctx-sep" />
        {item('Delete', onDelete, { danger: true })}
      </div>
    </>
  )
}
