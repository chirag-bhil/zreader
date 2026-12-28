import { useMemo } from 'react'
import { BookOpen, Check, Info, Star } from 'lucide-react'
import type { Book } from '../types'
import { initials } from './BookDetailDialog'
import { assetUrl } from '../lib/base'
import { buildEnhancedSections, isFinishedBook } from '../lib/enhancedShelves'

/** Enhanced library home — the opt-in "real library" view. The classic
 *  grid/list stays the default and untouched; this renders INSTEAD of it
 *  when the reader turns it on (Settings → Library, or the shelves toggle).
 *  It ignores sort/group/search chrome on purpose: search and group
 *  drill-downs fall back to the classic views where they belong. */

interface Props {
  books: Book[]
  onOpen: (book: Book) => void
  onDetails: (book: Book) => void
  offlineCachedIds: Set<string>
}

export function EnhancedLibrary({ books, onOpen, onDetails, offlineCachedIds }: Props) {
  const { hero, shelves } = useMemo(() => buildEnhancedSections(books), [books])

  if (!books.length) return null

  return (
    <div className="enh-library">
      {hero && (
        <section className="enh-hero">
          <button
            className="enh-hero-cover"
            onClick={() => onOpen(hero)}
            title={`Open ${hero.title}`}
            aria-label={`Open ${hero.title}`}
          >
            {hero.cover_url
              ? <img src={assetUrl(hero.cover_url)} alt="" draggable={false} />
              : <span className="enh-cover-fallback">{initials(hero.title)}</span>}
            <span className="enh-spine" aria-hidden="true" />
            {offlineCachedIds.has(hero.id) && <span className="enh-offline-dot" title="Available offline" />}
          </button>
          <div className="enh-hero-info">
            <span className="enh-kicker">Continue reading</span>
            <h2>{hero.title}</h2>
            <p className="enh-hero-author">{hero.author || 'Unknown author'}</p>
            {hero.progress_fraction != null && (
              <div className="enh-progress">
                <div className="enh-progress-bar">
                  <span style={{ width: `${Math.round(hero.progress_fraction * 100)}%` }} />
                </div>
                <span className="enh-progress-label">
                  {Math.round(hero.progress_fraction * 100)}% through
                  {isFinishedBook(hero) ? ' · finished' : ''}
                </span>
              </div>
            )}
            <div className="enh-hero-actions">
              <button className="btn primary" onClick={() => onOpen(hero)}>
                <BookOpen size={15} /> {hero.progress_fraction ? 'Resume' : 'Start reading'}
              </button>
              <button className="btn ghost" onClick={() => onDetails(hero)}>
                <Info size={15} /> Details
              </button>
            </div>
          </div>
        </section>
      )}
      {shelves.map(shelf => (
        <Shelf
          key={shelf.title}
          shelf={shelf}
          onOpen={onOpen}
          onDetails={onDetails}
          offlineCachedIds={offlineCachedIds}
        />
      ))}
    </div>
  )
}

function Shelf({
  shelf, onOpen, onDetails, offlineCachedIds,
}: {
  shelf: { title: string; books: Book[]; numbered?: boolean }
  onOpen: (book: Book) => void
  onDetails: (book: Book) => void
  offlineCachedIds: Set<string>
}) {
  return (
    <section className="enh-shelf">
      <header className="enh-shelf-head">
        <h3>{shelf.title}</h3>
        <span className="enh-shelf-count">{shelf.books.length} {shelf.books.length === 1 ? 'book' : 'books'}</span>
      </header>
      <div className="enh-shelf-row">
        {shelf.books.map(b => {
          const pct = b.progress_fraction != null ? Math.round(b.progress_fraction * 100) : 0
          return (
            <div className="enh-book" key={b.id}>
              <button
                className="enh-cover-btn"
                onClick={() => onOpen(b)}
                title={`Open ${b.title}`}
                aria-label={`Open ${b.title}`}
              >
                {b.cover_url
                  ? <img src={assetUrl(b.cover_url)} alt="" loading="lazy" draggable={false} />
                  : <span className="enh-cover-fallback">{initials(b.title)}</span>}
                <span className="enh-spine" aria-hidden="true" />
                {isFinishedBook(b) && (
                  <span className="enh-read-badge" title="Finished"><Check size={11} strokeWidth={3} /></span>
                )}
                {b.favorite && (
                  <span className="enh-fav-badge" title="Favorite"><Star size={10} fill="currentColor" /></span>
                )}
                {offlineCachedIds.has(b.id) && <span className="enh-offline-dot" title="Available offline" />}
              </button>
              <span className="enh-book-title" title={b.title}>
                {shelf.numbered && b.series_index != null ? `${b.series_index}. ` : ''}{b.title}
              </span>
              <span className="enh-book-author" title={b.author}>{b.author || '\u00a0'}</span>
              {pct > 0 && (
                <span className="enh-mini-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
              )}
              <button
                className="enh-book-info"
                onClick={() => onDetails(b)}
                title="Book details"
                aria-label={`Details for ${b.title}`}
              >
                <Info size={13} />
              </button>
            </div>
          )
        })}
      </div>
    </section>
  )
}
