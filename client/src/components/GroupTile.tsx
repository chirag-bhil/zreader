import { memo, useState } from 'react'
import { Check } from 'lucide-react'
import type { Book } from '../types'
import type { BookGroup, LibraryViewMode } from '../hooks/useLibrary'
import { initials } from './BookDetailDialog'
import { assetUrl } from '../lib/base'
import { useLongPress } from '../lib/useLongPress'

interface Props {
  group: BookGroup
  mode: LibraryViewMode
  selectable?: boolean
  selectedAll?: boolean
  selectedSome?: boolean
  onToggleSelect?: (group: BookGroup) => void
  onOpen: (group: BookGroup) => void
  onContextMenu?: (group: BookGroup, e: React.MouseEvent) => void
}

function MiniCover({ book }: { book: Book }) {
  const [failed, setFailed] = useState(false)
  // a broken cover URL must fall back to the initials placeholder (BookCard
  // does the same) — hiding the img alone left blank holes in the collage
  return book.cover_url && !failed
    ? (
      <img src={assetUrl(book.cover_url)} alt="" loading="lazy" decoding="async"
        onError={() => setFailed(true)} />
    )
    : <div className="cover-placeholder group-mini-init">{initials(book.title)}</div>
}

/** aggregate reading state for the tile's meta line — the reader should see
 *  how far into a series they are without opening it */
export const groupStats = (books: Book[]) => {
  const finished = books.filter(b => b.status === 'completed' || b.completed_at != null).length
  const reading = books.filter(b =>
    (b.status === 'reading' || b.status === 'paused'
      || ((b.progress_fraction ?? 0) > 0.005 && (b.progress_fraction ?? 0) < 0.995))).length
  const started = books.filter(b => (b.progress_fraction ?? 0) > 0)
  const progress = started.length
    ? started.reduce((s, b) => s + (b.progress_fraction ?? 0), 0) / started.length
    : 0
  return { finished, reading, progress }
}

export function GroupTile({ group, mode, selectable, selectedAll, selectedSome, onToggleSelect, onOpen, onContextMenu }: Props) {
  const total = group.books.length
  const covers = group.books.slice(0, mode === 'grid' ? 4 : 8)
  const hidden = total - covers.length
  const stats = groupStats(group.books)
  // a lone book deserves a full cover, not one cell of an empty 2×2 grid
  const collageKind = total === 1 ? 'collage-1' : total === 2 ? 'collage-2' : 'collage-4'
  const metaBits = [
    `${total} ${total === 1 ? 'book' : 'books'}`,
    stats.finished > 0 ? `${stats.finished} finished` : null,
    stats.reading > 0 ? `${stats.reading} reading` : null,
  ].filter(Boolean)
  const longPress = useLongPress(() => {
    if (selectable || !onContextMenu) return
    onContextMenu(group, { clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 } as React.MouseEvent)
  })
  return (
    <div
      className={`group-tile group-tile-${mode}${selectable ? ' selectable' : ''}${selectedAll ? ' selected' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${group.name}, ${metaBits.join(', ')}`}
      onClick={selectable
        ? () => onToggleSelect?.(group)
        : () => { if (!longPress.wasLongPress()) onOpen(group) }}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
      onKeyDown={e => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (selectable) onToggleSelect?.(group)
        else onOpen(group)
      }}
      onContextMenu={e => {
        if (onContextMenu) {
          e.preventDefault()
          onContextMenu(group, e)
        }
      }}
    >
      {mode === 'grid' ? (
        <>
          <div className={`book-cover group-collage ${collageKind}`}>
            {covers.map(book => <MiniCover key={book.id} book={book} />)}
            {hidden > 0 && <span className="group-more" aria-hidden="true">+{hidden}</span>}
          </div>
          <div className="group-info">
            <span className="group-name" title={group.name}>{group.name}</span>
            <span className="group-count">{metaBits.join(' · ')}</span>
            {stats.progress > 0 && (
              <span className="group-progress" aria-hidden="true">
                <span style={{ width: `${Math.round(stats.progress * 100)}%` }} />
              </span>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="group-strip">
            {covers.map(book => (
              <div key={book.id} className="group-strip-cover">
                <MiniCover book={book} />
                {group.kind === 'series' && book.series_index != null && (
                  <span className="group-strip-index" aria-hidden="true">{book.series_index}</span>
                )}
              </div>
            ))}
            {hidden > 0 && <span className="group-more group-more-inline" aria-hidden="true">+{hidden}</span>}
          </div>
          <div className="group-list-info">
            <span className="group-name" title={group.name}>{group.name}</span>
            <span className="group-count">{metaBits.join(' · ')}</span>
            {stats.progress > 0 && (
              <span className="group-progress" aria-hidden="true">
                <span style={{ width: `${Math.round(stats.progress * 100)}%` }} />
              </span>
            )}
          </div>
        </>
      )}
      {selectable && (
        <span className={`select-check${selectedAll ? ' checked' : selectedSome ? ' some' : ''}`}>
          {selectedAll && <Check size={13} strokeWidth={3} />}
        </span>
      )}
    </div>
  )
}

export const MemoGroupTile = memo(GroupTile)
