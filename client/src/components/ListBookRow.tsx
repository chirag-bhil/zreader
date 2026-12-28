import { memo, useState } from 'react'
import { Star, Info, X, Check } from 'lucide-react'
import type { Book } from '../types'
import { initials } from './BookDetailDialog'
import { assetUrl } from '../lib/base'
import { useLongPress } from '../lib/useLongPress'
import { formatBytes as formatSize } from '../lib/format'

interface Props {
  book: Book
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

export function ListBookRow({ book, selectable, selected, onToggleSelect, onOpen, onInfo, onToggleFavorite, onDelete, onContextMenu }: Props) {
  const progress = book.progress_fraction
  const [coverFailed, setCoverFailed] = useState(false)
  const longPress = useLongPress(() => {
    if (selectable || !onContextMenu) return
    onContextMenu(book, { clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 } as React.MouseEvent)
  })
  return (
    <div
      className={`book-row${selectable ? ' selectable' : ''}${selected ? ' selected' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${book.title}${book.author ? ` by ${book.author}` : ''}`}
      onClick={selectable
        ? () => onToggleSelect?.(book.id)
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
      <div className="book-row-cover">
        {book.cover_url && !coverFailed
          ? <img src={assetUrl(book.cover_url)} alt={book.title} loading="lazy"
            onError={() => setCoverFailed(true)} />
          : <div className="cover-placeholder">{initials(book.title)}</div>}
        {selectable && (
          <span className={`select-check row-check${selected ? ' checked' : ''}`}>
            {selected && <Check size={12} strokeWidth={3} />}
          </span>
        )}
      </div>
      <div className="book-row-info">
        <div className="book-title" title={book.title}>{book.title}</div>
        <div className="book-author">{book.author || 'Unknown author'}</div>
        <div className="book-row-meta">
          {book.status && <span className={`status-badge status-${book.status} inline-badge`}>{STATUS_LABEL[book.status]}</span>}
          {book.series && <span className="book-row-series">{book.series}{book.series_index != null ? ` #${book.series_index}` : ''}</span>}
          <span>{formatSize(book.size)}</span>
          {book.page_count != null && <span>{book.page_count} pages</span>}
          <span>{new Date(book.created_at).toLocaleDateString()}</span>
        </div>
        {progress != null && (
          <div className="book-progress">
            <div className="book-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
      </div>
      <div className="book-row-actions">
        {!selectable && (
          <>
            <button
              className={`book-action row-action${book.favorite ? ' favorited' : ''}`}
              title={book.favorite ? 'Remove from favorites' : 'Add to favorites'}
              onClick={e => {
                e.stopPropagation()
                onToggleFavorite(book)
              }}
            >
              <Star size={14} fill={book.favorite ? 'currentColor' : 'none'} />
            </button>
            <button
              className="book-action row-action"
              title="Book details"
              onClick={e => {
                e.stopPropagation()
                onInfo(book)
              }}
            >
              <Info size={14} />
            </button>
          </>
        )}
        <button
          className="book-action row-action book-action-danger"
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
    </div>
  )
}

export const MemoListBookRow = memo(ListBookRow)
