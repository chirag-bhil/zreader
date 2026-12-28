import { memo, useState } from 'react'
import { Star, Info, X, Check } from 'lucide-react'
import type { Book } from '../types'
import { initials } from './BookDetailDialog'
import { assetUrl } from '../lib/base'
import { useLongPress } from '../lib/useLongPress'
import { formatBytes as formatSize } from '../lib/format'

interface Props {
  book: Book
  /** true when this book has a cached offline copy (shows the badge) */
  offlineCached?: boolean
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (id: string) => void
  onOpen: (book: Book) => void
  onInfo: (book: Book) => void
  onToggleFavorite: (book: Book) => void
  onDelete: (id: string) => Promise<void>
  onContextMenu?: (book: Book, e: React.MouseEvent) => void
}

const STATUS_LABEL: Record<string, string> = {
  reading: 'Reading',
  paused: 'Paused',
  completed: 'Completed',
  unread: 'Not started',
}

export function BookCard({ book, offlineCached, selectable, selected, onToggleSelect, onOpen, onInfo, onToggleFavorite, onDelete, onContextMenu }: Props) {
  const progress = book.progress_fraction
  const [coverFailed, setCoverFailed] = useState(false)
  // explicit press-and-hold opens the action sheet on touch — the browser's
  // synthesized contextmenu is unreliable on iOS and fires while scrolling
  const longPress = useLongPress(() => {
    if (selectable || !onContextMenu) return
    // reuse the context-menu path with a synthetic position (center of card)
    onContextMenu(book, { clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 } as React.MouseEvent)
  })

  return (
    <div
      className={`book-card${selectable ? ' selectable' : ''}${selected ? ' selected' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${book.title}${book.author ? ` by ${book.author}` : ''}`}
      onClick={selectable
        ? () => onToggleSelect?.(book.id)
        // swallow the tap that follows a consumed long-press (it would
        // otherwise open the book right after the sheet appears)
        : () => { if (!longPress.wasLongPress()) onOpen(book) }}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
      onKeyDown={e => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (selectable) onToggleSelect?.(book.id)
        else onOpen(book)
      }}
      onContextMenu={e => {
        if (onContextMenu) {
          e.preventDefault()
          onContextMenu(book, e)
        }
      }}
    >
      <div className="book-cover">
        {book.cover_url && !coverFailed
          ? (
            <img src={assetUrl(book.cover_url)} alt={book.title} loading="lazy"
              onError={() => setCoverFailed(true)} />
          )
          : <div className="cover-placeholder">{initials(book.title)}</div>}
        {selectable && (
          <span className={`select-check${selected ? ' checked' : ''}`}>
            {selected && <Check size={13} strokeWidth={3} />}
          </span>
        )}
        {book.status && (
          <span className={`status-badge status-${book.status}`}>{STATUS_LABEL[book.status]}</span>
        )}
        {offlineCached && (
          <span className="offline-badge" title="Downloaded — readable offline"><Check size={11} strokeWidth={3} /></span>
        )}
        {!selectable && (
          <div className="book-actions">
            <button
              className={`book-action${book.favorite ? ' favorited' : ''}`}
              title={book.favorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={e => {
                e.stopPropagation()
                onToggleFavorite(book)
              }}
            >
              <Star size={14} fill={book.favorite ? 'currentColor' : 'none'} />
            </button>
            <button
              className="book-action"
              title="Book details"
              onClick={e => {
                e.stopPropagation()
                onInfo(book)
              }}
            >
              <Info size={14} />
            </button>
            <button
              className="book-action book-action-danger"
              title="Remove from library"
              onClick={e => {
                e.stopPropagation()
                if (confirm(`Remove "${book.title}" from the library?`)) {
                  void onDelete(book.id)
                }
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="book-info">
        <div className="book-title" title={book.title}>{book.title}</div>
        <div className="book-author">{book.author || 'Unknown author'}</div>
        <div className="book-meta">{formatSize(book.size)}</div>
        {progress != null && (
          <div className="book-progress">
            <div className="book-progress-fill"
              style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
      </div>
    </div>
  )
}

export const MemoBookCard = memo(BookCard)
