import { memo } from 'react'
import { Bookmark as BookmarkIcon, X } from 'lucide-react'
import type { Bookmark } from '../../types'

interface Props {
  bookmarks: Bookmark[]
  onOpen: (cfi: string) => void
  onRemove: (id: string) => void
}

export const BookmarksPanel = memo(function BookmarksPanel({ bookmarks, onOpen, onRemove }: Props) {
  if (!bookmarks.length)
    return (
      <p className="sidebar-empty">
        No bookmarks yet. Tap the bookmark button in the header to save your place.
      </p>
    )

  return (
    <ul className="bookmark-list">
      {bookmarks.map(b => (
        <li key={b.id} className="bookmark-item">
          <button className="bookmark-open" onClick={() => onOpen(b.cfi)}>
            <span className="bookmark-icon"><BookmarkIcon size={14} fill="currentColor" strokeWidth={1.8} /></span>
            <span className="bookmark-text">
              <span className="bookmark-label">{b.label}</span>
              <span className="bookmark-date">
                {new Date(b.created_at).toLocaleString()}
              </span>
            </span>
          </button>
          <button className="annotation-delete" title="Delete bookmark" aria-label="Delete bookmark"
            onClick={() => onRemove(b.id)}><X size={13} /></button>
        </li>
      ))}
    </ul>
  )
})