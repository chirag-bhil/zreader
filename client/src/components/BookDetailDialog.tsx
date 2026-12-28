import { useEffect, useRef, useState } from 'react'
import { Loader2, Search, Star, X, Plus } from 'lucide-react'
import { applyBookMetadata, refreshBookCover, restoreBookCover, searchBookCovers, searchBookMetadata, type CoverCandidate } from '../api'
import type { Book, BookPatch, BookStatus, Collection, MetadataCandidate, Tag } from '../types'
import { assetUrl } from '../lib/base'
import { formatBytes as formatSize } from '../lib/format'

interface Props {
  book: Book
  collections: Collection[]
  tags: Tag[]
  onUpdate: (id: string, patch: BookPatch) => Promise<Book>
  onToggleFavorite: () => void
  onToggleCollection: (collectionId: string) => void
  onToggleTag: (tagId: string) => void
  onSetStatus: (status: BookStatus | null) => void
  onManageCollections: () => void
  onOpen: (book: Book) => void
  onClose: () => void
  /** fired after cover refresh / enrichment so the library grid behind the dialog stays in sync */
  onChanged?: (book: Book) => void
}

const STATUS_OPTIONS: { id: BookStatus; label: string }[] = [
  { id: 'unread', label: 'Not started' },
  { id: 'reading', label: 'Reading' },
  { id: 'paused', label: 'Paused' },
  { id: 'completed', label: 'Completed' },
]

/** the edit form's pristine values for a book — the draft is (re)seeded from
 *  this whenever we enter edit mode or the book itself changes, so an
 *  abandoned draft can never be shown (or saved) as if it were current */
const formFrom = (book: Book) => ({
  title: book.title,
  author: book.author,
  publisher: book.publisher ?? '',
  language: book.language ?? '',
  published_date: book.published_date?.slice(0, 10) ?? '',
  series: book.series ?? '',
  series_index: book.series_index != null ? String(book.series_index) : '',
  description: book.description ?? '',
})

export function initials(title: string): string {
  const words = title.split(/\s+/).filter(Boolean).slice(0, 2)
  return words.map(w => w[0]?.toUpperCase() ?? '').join('') || '?'
}

function formatDate(v: string | null): string {
  if (!v) return ''
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return v.slice(0, 10)
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function cleanText(v: string): string {
  return v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function Field({ label, value }: { label: string; value: string }) {
  if (!value) return null
  return (
    <div className="meta-row">
      <span className="meta-label">{label}</span>
      <span className="meta-value">{value}</span>
    </div>
  )
}

export function BookDetailDialog({ book: initial, collections, tags, onUpdate, onToggleFavorite, onToggleCollection, onToggleTag, onSetStatus, onManageCollections, onOpen, onClose, onChanged }: Props) {
  const [book, setBook] = useState(initial)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [searchingMetadata, setSearchingMetadata] = useState(false)
  const [applyingMetadata, setApplyingMetadata] = useState<string | null>(null)
  const [metadataMatches, setMetadataMatches] = useState<MetadataCandidate[] | null>(null)
  const [coverError, setCoverError] = useState<string | null>(null)
  const [coverPickerOpen, setCoverPickerOpen] = useState(false)
  const [coverCandidates, setCoverCandidates] = useState<CoverCandidate[] | null>(null)
  const [coverSearching, setCoverSearching] = useState(false)
  const [pickedCoverId, setPickedCoverId] = useState<number | null>(null)
  const [applyingCover, setApplyingCover] = useState(false)
  const [restoringCover, setRestoringCover] = useState(false)
  const [hasOriginalCover, setHasOriginalCover] = useState(false)
  const [coverNonce, setCoverNonce] = useState(0)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [form, setForm] = useState(() => formFrom(initial))

  useEffect(() => {
    setBook(initial)
  }, [initial])

  // a save, a cover refresh or an applied metadata match replaces `book` —
  // reseed the draft so the editor never shows (or re-saves) a stale form.
  // Skipped while editing so an external update (e.g. the header favorite
  // toggle) can't clobber a half-typed draft.
  useEffect(() => {
    if (!editing) setForm(formFrom(book))
  }, [book, editing])

  const isDirty = () => {
    const saved = formFrom(book)
    return (Object.keys(saved) as (keyof typeof form)[]).some(k => form[k] !== saved[k])
  }

  // closing from the backdrop, Esc or ✕ while there are unsaved edits must
  // not silently throw away what was typed
  const requestClose = () => {
    if (editing && isDirty() && !confirm('Discard your unsaved changes?')) return
    onClose()
  }
  const closeRef = useRef(requestClose)
  useEffect(() => { closeRef.current = requestClose })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(f => ({ ...f, [key]: e.target.value }))

  const startEditing = () => {
    // always seed from the stored book: a draft abandoned via Cancel (or a
    // discarded close) must not resurface as the next edit's starting point
    setForm(formFrom(book))
    setEditing(true)
  }

  const save = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      const patch: BookPatch = {
        title: form.title.trim() || undefined,
        author: form.author.trim() || undefined,
        publisher: form.publisher.trim() || null,
        language: form.language.trim() || null,
        published_date: form.published_date.trim() || null,
        series: form.series.trim() || null,
        series_index: form.series_index.trim() === ''
          ? null
          : (Number.isFinite(Number(form.series_index)) ? Number(form.series_index) : null),
        description: form.description.trim() || null,
      }
      const updated = await onUpdate(book.id, patch)
      setBook(updated)
      setEditing(false)
    } catch (err) {
      console.error('Failed to update book', err)
      setSaveError(err instanceof Error ? err.message : 'Could not save the changes')
    } finally {
      setSaving(false)
    }
  }

  const searchCovers = async () => {
    setCoverSearching(true)
    setCoverError(null)
    try {
      const r = await searchBookCovers(book.id)
      setCoverCandidates(r.candidates)
      setHasOriginalCover(r.hasOriginal)
      if (!r.candidates.length) setCoverError('No covers found online — try editing the title or author first')
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : 'Cover search failed')
    } finally {
      setCoverSearching(false)
    }
  }

  const openCoverPicker = () => {
    setCoverPickerOpen(true)
    setPickedCoverId(null)
    void searchCovers()
  }

  // apply the previewed candidate — nothing changes until this is pressed,
  // and the original cover is snapshotted server-side so it can be restored
  const applyPickedCover = async () => {
    if (pickedCoverId == null) return
    setApplyingCover(true)
    setCoverError(null)
    try {
      const updated = await refreshBookCover(book.id, pickedCoverId)
      setBook(updated)
      setCoverNonce(n => n + 1)
      setCoverPickerOpen(false)
      onChanged?.(updated)
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : 'Could not apply the cover')
    } finally {
      setApplyingCover(false)
    }
  }

  const restoreCover = async () => {
    setRestoringCover(true)
    setCoverError(null)
    try {
      const updated = await restoreBookCover(book.id)
      setBook(updated)
      setCoverNonce(n => n + 1)
      setCoverPickerOpen(false)
      setHasOriginalCover(false)
      onChanged?.(updated)
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : 'Could not restore the original cover')
    } finally {
      setRestoringCover(false)
    }
  }

  const findMetadata = async () => {
    setSearchingMetadata(true)
    setCoverError(null)
    try {
      const matches = await searchBookMetadata(book.id)
      setMetadataMatches(matches)
      if (!matches.length) setCoverError('No matching metadata found')
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : 'Metadata search failed')
    } finally {
      setSearchingMetadata(false)
    }
  }

  const applyMetadata = async (candidate: MetadataCandidate) => {
    setApplyingMetadata(candidate.key)
    setCoverError(null)
    try {
      const updated = await applyBookMetadata(book.id, candidate)
      setBook(updated)
      setMetadataMatches(null)
      onChanged?.(updated)
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : 'Could not apply metadata')
    } finally {
      setApplyingMetadata(null)
    }
  }

  const meta: [string, string][] = [
    ['Publisher', book.publisher ?? ''],
    ['Language', book.language ?? ''],
    ['Published', formatDate(book.published_date)],
    ['Pages', book.page_count != null ? String(book.page_count) : ''],
    ['Size', formatSize(book.size)],
    ['Added', formatDate(new Date(book.created_at).toISOString())],
  ]

  return (
    <div className="dialog-backdrop" onMouseDown={() => requestClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Book details" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>Book details</h2>
          <div className="dialog-header-actions">
            <button
              className={`favorite-btn${book.favorite ? ' favorited' : ''}`}
              onClick={onToggleFavorite}
              title={book.favorite ? 'Remove from favorites' : 'Add to favorites'}
            >
              {book.favorite ? <Star size={17} fill="currentColor" /> : <Star size={17} />}
            </button>
            <button className="modal-close" onClick={() => requestClose()} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
          </div>
        </header>

        <div className="dialog-body">
          {!editing ? (
            <>
              <div className="detail-top">
                <div className="detail-cover">
                  {book.cover_url
                    ? <img src={assetUrl(book.cover_url) + (coverNonce ? `?v=${coverNonce}` : '')} alt={book.title} />
                    : <div className="cover-placeholder">{initials(book.title)}</div>}
                </div>
                <div className="detail-heading">
                  <h3>{book.title}</h3>
                  <div className="detail-author">{book.author || 'Unknown author'}</div>
                  {book.series && (
                    <div className="detail-series">
                      {book.series}{book.series_index != null ? ` · Book ${book.series_index}` : ''}
                    </div>
                  )}
                  <div className="detail-meta">
                    {meta.map(([label, value]) => (
                      <Field key={label} label={label} value={value} />
                    ))}
                  </div>
                </div>
              </div>
              {book.description && (
                <div className="detail-description">
                  <h4>About this book</h4>
                  <p>{cleanText(book.description)}</p>
                </div>
              )}
              {coverPickerOpen && (
                <div className="cover-picker">
                  <div className="metadata-matches-header">
                    <h4>Choose a cover</h4>
                    <span>{coverSearching ? 'searching…' : `${coverCandidates?.length ?? 0} found`}</span>
                  </div>
                  {coverSearching && <p className="muted">Looking up covers online…</p>}
                  {!coverSearching && !!coverCandidates?.length && (
                    <div className="cover-grid">
                      <div className={`cover-option${pickedCoverId === null ? ' selected' : ''}`}>
                        {book.cover_url
                          ? <img src={assetUrl(book.cover_url) + (coverNonce ? `?v=${coverNonce}` : '')} alt="Current cover" />
                          : <div className="cover-placeholder">{initials(book.title)}</div>}
                        <span className="cover-option-label">Current</span>
                      </div>
                      {coverCandidates.map(c => (
                        <button
                          key={c.coverId}
                          type="button"
                          className={`cover-option${pickedCoverId === c.coverId ? ' selected' : ''}`}
                          onClick={() => setPickedCoverId(c.coverId)}
                          title={`${c.title}${c.author ? ` — ${c.author}` : ''}${c.year ? ` (${c.year})` : ''}`}
                        >
                          <img src={assetUrl(`/api/cover-preview/${c.coverId}`)} alt="" loading="lazy" />
                          <span className="cover-option-label">{c.year ?? '\u00a0'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="cover-picker-actions">
                    <button className="btn ghost small" onClick={() => void searchCovers()} disabled={coverSearching}>
                      <Search size={13} /> Search again
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() => void restoreCover()}
                      disabled={restoringCover || !hasOriginalCover}
                      title={hasOriginalCover ? 'Restore the cover the book was imported with' : 'The original cover is untouched'}
                    >
                      {restoringCover ? 'Restoring…' : 'Restore original'}
                    </button>
                    <button
                      className="btn primary small"
                      onClick={() => void applyPickedCover()}
                      disabled={pickedCoverId == null || applyingCover}
                    >
                      {applyingCover ? 'Applying…' : 'Apply selected'}
                    </button>
                  </div>
                </div>
              )}
              {metadataMatches && (
                <div className="metadata-matches">
                  <div className="metadata-matches-header">
                    <h4>Online matches</h4>
                    <span>{metadataMatches.length} found</span>
                  </div>
                  {metadataMatches.length === 0 ? (
                    <p className="muted">Try editing the title or author, then search again.</p>
                  ) : (
                    <div className="metadata-match-list">
                      {metadataMatches.map(candidate => (
                        <div className="metadata-match" key={candidate.key}>
                          <div className="metadata-match-info">
                            <strong>{candidate.title}</strong>
                            <span>{candidate.author || 'Unknown author'}{candidate.year ? ` · ${candidate.year}` : ''}</span>
                            {candidate.publisher && <span>{candidate.publisher}</span>}
                          </div>
                          <button className="btn ghost small" onClick={() => void applyMetadata(candidate)} disabled={applyingMetadata !== null}>
                            {applyingMetadata === candidate.key ? <><Loader2 size={13} className="spin" /> Applying…</> : 'Apply'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="detail-collections">
                <h4>Status</h4>
                <div className="segmented status-segmented">
                  <button className={book.status == null ? 'active' : ''} onClick={() => onSetStatus(null)}>
                    Auto
                  </button>
                  {STATUS_OPTIONS.map(s => (
                    <button key={s.id}
                      className={book.status === s.id ? 'active' : ''}
                      onClick={() => onSetStatus(s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="detail-collections">
                <h4>Collections</h4>
                {collections.length === 0 ? (
                  <div className="collection-empty">
                    <p>No collections yet — create one to organize your books.</p>
                    <button className="btn ghost small" onClick={onManageCollections}>
                      <Plus size={13} /> New collection…
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="collection-checks">
                      {collections.map(c => (
                        <label key={c.id} className="collection-check">
                          <input
                            type="checkbox"
                            checked={book.collections.includes(c.id)}
                            onChange={() => onToggleCollection(c.id)}
                          />
                          <span>{c.name}</span>
                        </label>
                      ))}
                    </div>
                    <button className="collection-manage" onClick={onManageCollections}>
                      Manage collections
                    </button>
                  </>
                )}
              </div>
              <div className="detail-collections">
                <h4>Tags</h4>
                {tags.length === 0 ? (
                  <div className="collection-empty">
                    <p>No tags yet — right-click a book to tag it, or manage them here.</p>
                    <button className="btn ghost small" onClick={onManageCollections}>
                      Manage tags
                    </button>
                  </div>
                ) : (
                  <div className="collection-checks">
                    {tags.map(t => (
                      <label key={t.id} className="collection-check">
                        <input
                          type="checkbox"
                          checked={book.tags.includes(t.id)}
                          onChange={() => onToggleTag(t.id)}
                        />
                        <span>#{t.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="detail-form">
              <label>Title
                <input value={form.title} onChange={set('title')} />
              </label>
              <label>Author
                <input value={form.author} onChange={set('author')} />
              </label>
              <div className="detail-form-row">
                <label>Series
                  <input value={form.series} onChange={set('series')} placeholder="Optional" />
                </label>
                <label>Book no.
                  <input value={form.series_index} onChange={set('series_index')}
                    inputMode="decimal" placeholder="—" />
                </label>
              </div>
              <div className="detail-form-row">
                <label>Publisher
                  <input value={form.publisher} onChange={set('publisher')} />
                </label>
                <label>Language
                  <input value={form.language} onChange={set('language')} placeholder="en" />
                </label>
              </div>
              <label>Published
                <input type="date" value={form.published_date} onChange={set('published_date')} />
              </label>
              <label>Description
                <textarea rows={5} value={form.description} onChange={set('description')} />
              </label>
            </div>
          )}
        </div>

        <footer className="dialog-footer">
          {editing ? (
            <>
              {saveError && <span className="error-text">{saveError}</span>}
              <button className="btn ghost" onClick={() => setEditing(false)} disabled={saving}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void save()} disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </>
          ) : (
            <>
              <button className="btn ghost" onClick={startEditing}>Edit details</button>
              <button className="btn ghost" onClick={openCoverPicker} disabled={coverSearching}>
                Change cover…
              </button>
              <button className="btn ghost" onClick={() => void findMetadata()} disabled={searchingMetadata}>
                {searchingMetadata ? <><Loader2 size={14} className="spin" /> Searching…</> : <><Search size={14} /> Find metadata</>}
              </button>
              {coverError && <span className="error-text cover-error">{coverError}</span>}
              <button className="btn primary" onClick={() => onOpen(book)}>Open book</button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
