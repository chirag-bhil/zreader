import { ArrowLeft, Bookmark, BookOpen, Check, Compass, ExternalLink, Search, SlidersHorizontal, Sparkles, ThumbsUp, EyeOff } from 'lucide-react'
import { BottomSheet } from './BottomSheet'
import { BrandMark } from './BrandMark'
import { initials } from './BookDetailDialog'
import './discover.css'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { authedFetch } from '../api'
import { titleKey } from '../lib/discoverTitles'
import type { MetadataCandidate } from '../types'

type Preferences = { personalize: boolean; aiEnabled: boolean; aiSearch: boolean; aiSuggestions: boolean }
type Feedback = { book: MetadataCandidate; preference: 'like' | 'hide' }
type DiscoverBook = MetadataCandidate & { reason?: string }
type Recommendations = {
  books: DiscoverBook[]
  profile: {
    authors: string[]
    subjects: string[]
    coldStart: boolean
    summary: { read: number; saved: number; liked: number; hidden: number }
  }
  notices: string[]
}
const defaults: Preferences = { personalize: false, aiEnabled: false, aiSearch: false, aiSuggestions: false }
const SUBJECTS = ['Fiction', 'Mystery', 'Fantasy', 'Science fiction', 'Romance', 'History', 'Biography', 'Poetry']

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await authedFetch(url, init)
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: string; error?: string }
    throw new Error(body.message || body.error || 'Request failed')
  }
  return response.status === 204 ? undefined as T : await response.json() as T
}
const put = (body: unknown): RequestInit => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** Open Library often lists the same work under several editions; keep one. */
function dedupeWorks(books: DiscoverBook[]): DiscoverBook[] {
  const seen = new Set<string>()
  return books.filter(book => {
    const key = titleKey(book.title)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function Cover({ id }: { id: number }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    void authedFetch(`/api/discover/cover/${id}`).then(async response => {
      if (!response.ok) return
      const blob = await response.blob()
      if (!cancelled) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl) }
    }).catch(() => {})
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [id])
  return url ? <img className="discover-cover" src={url} alt="" loading="lazy" /> : null
}

function SkeletonGrid({ count = 8 }: { count?: number }) {
  return <div className="dc-grid" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => <div className="dc-skeleton" key={index}>
      <span /><i /><i />
    </div>)}
  </div>
}

export function DiscoverView({ onBack }: { onBack: () => void }) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [subject, setSubject] = useState('Fiction')
  const [shelf, setShelf] = useState<DiscoverBook[]>([])
  const [shelfStatus, setShelfStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [retry, setRetry] = useState(0)
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const closeDetails = useCallback(() => setSelected(null), [])
  const generation = useRef(0)
  const [booted, setBooted] = useState(false)
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<'catalog' | 'ai'>('catalog')
  const [books, setBooks] = useState<DiscoverBook[]>([])
  const [wishlist, setWishlist] = useState<DiscoverBook[]>([])
  const [feedback, setFeedback] = useState<Feedback[]>([])
  const [prefs, setPrefs] = useState(defaults)
  const [tab, setTab] = useState<'browse' | 'wishlist'>('browse')
  const [suggestions, setSuggestions] = useState<DiscoverBook[]>([])
  const [suggestStatus, setSuggestStatus] = useState<'idle' | 'loading' | 'ready'>('idle')
  const [recoReason, setRecoReason] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState<DiscoverBook | null>(null)
  const [details, setDetails] = useState<{ description: string; subjects: string[] } | null>(null)
  const [detailsError, setDetailsError] = useState('')

  useEffect(() => {
    void Promise.all([json<DiscoverBook[]>('/api/discover/wishlist'), json<Preferences>('/api/discover/preferences'), json<Feedback[]>('/api/discover/feedback')])
      .then(([saved, settings, votes]) => { setWishlist(saved); setPrefs({ ...defaults, ...settings }); setFeedback(votes) })
      .catch(e => setError(e.message))
      .finally(() => setBooted(true))
  }, [])
  useEffect(() => {
    if (!prefs.aiEnabled || !prefs.aiSearch) setSearchMode('catalog')
  }, [prefs.aiEnabled, prefs.aiSearch])
  useEffect(() => {
    if (!prefs.personalize) { setSuggestions([]); setSuggestStatus('idle'); setRecoReason(''); return }
    let cancelled = false
    setSuggestStatus('loading')
    void json<Recommendations>('/api/discover/recommendations')
      .then(data => {
        if (cancelled) return
        setSuggestions(dedupeWorks(data.books))
        const { read, saved, liked } = data.profile.summary
        const signals = [
          read ? `${read} ${read === 1 ? 'book' : 'books'} in your library` : '',
          saved ? `${saved} saved` : '',
          liked ? `${liked} liked` : '',
        ].filter(Boolean)
        setRecoReason(data.profile.coldStart
          ? 'Read, favorite or save a few books and recommendations will appear here.'
          : signals.length ? `Personalized from ${signals.join(' · ')}.` : 'Personalized from your library.')
        if (data.notices.length) setNotice(data.notices[0])
        setSuggestStatus('ready')
      })
      .catch((e: Error) => {
        if (!cancelled) { setSuggestions([]); setRecoReason(e.message); setSuggestStatus('ready') }
      })
    return () => { cancelled = true }
  }, [prefs.personalize, feedback, wishlist])

  useEffect(() => {
    if (searched || tab !== 'browse') return
    const controller = new AbortController()
    setShelfStatus('loading')
    json<DiscoverBook[]>(`/api/discover/search?q=${encodeURIComponent('subject:' + subject.toLowerCase())}`, { signal: controller.signal })
      .then(results => { if (!controller.signal.aborted) { setShelf(dedupeWorks(results)); setShelfStatus('ready') } })
      .catch(() => { if (!controller.signal.aborted) setShelfStatus('error') })
    return () => controller.abort()
  }, [subject, retry, searched, tab])

  async function savePrefs(next: Preferences) { try { await json('/api/discover/preferences', put(next)); setPrefs(next) } catch (e) { setError((e as Error).message) } }
  async function toggleWishlist(book: DiscoverBook) {
    const saved = wishlist.some(item => item.key === book.key)
    try { await json(saved ? `/api/discover/wishlist/${encodeURIComponent(book.key.split('/').pop()!)}` : '/api/discover/wishlist', saved ? { method: 'DELETE' } : put(book)); setWishlist(items => saved ? items.filter(item => item.key !== book.key) : [book, ...items]) } catch (e) { setError((e as Error).message) }
  }
  async function vote(book: DiscoverBook, preference: 'like' | 'hide' | 'clear') {
    const payload = preference !== 'clear' && selected?.key === book.key && details?.subjects.length
      ? { ...book, subjects: details.subjects }
      : book
    try {
      await json('/api/discover/feedback', put({ book: payload, preference }))
      setFeedback(items => preference === 'clear'
        ? items.filter(item => item.book.key !== book.key)
        : [{ book: payload, preference }, ...items.filter(item => item.book.key !== book.key)])
    } catch (e) { setError((e as Error).message) }
  }
  async function openDetails(book: DiscoverBook) {
    const current = ++generation.current
    setSelected(book)
    setDetails(null)
    setDetailsError('')
    try {
      const result = await json<{ description: string; subjects: string[] }>(`/api/discover/work/${encodeURIComponent(book.key.split('/').pop()!)}`)
      if (current === generation.current) setDetails(result)
    } catch (e) {
      if (current === generation.current) setDetailsError((e as Error).message)
    }
  }
  async function search(event: FormEvent) {
    event.preventDefault()
    const value = query.trim()
    if (!value || loading) return
    setLoading(true); setError(''); setNotice('')
    try {
      if (searchMode === 'ai') {
        const result = await json<{ books: DiscoverBook[]; queries: string[]; notice: string }>('/api/discover/find', { ...put({ request: value }), method: 'POST' })
        setBooks(dedupeWorks(result.books))
        setNotice(result.notice)
      } else {
        setBooks(dedupeWorks(await json<DiscoverBook[]>(`/api/discover/search?q=${encodeURIComponent(value)}`)))
      }
      setSearched(true)
    } catch (e) { setError((e as Error).message) } finally { setLoading(false) }
  }
  function toggleAi() {
    if (searchMode === 'ai') { setSearchMode('catalog'); setNotice(''); return }
    if (!prefs.aiEnabled || !prefs.aiSearch) {
      setSettingsOpen(true)
      setNotice('Turn on “Enable Discover AI” and “Search with AI” to use Ask AI.')
      return
    }
    setSearchMode('ai')
    setNotice('')
  }
  const hidden = new Set(feedback.filter(entry => entry.preference === 'hide').map(entry => entry.book.key))
  const saved = new Set(wishlist.map(book => book.key))
  const visible = (tab === 'wishlist' ? wishlist : searched ? books : shelf)
    .filter(book => tab === 'wishlist' || !hidden.has(book.key))
  const isShelf = tab === 'browse' && !searched
  const browseStatus = loading ? 'loading' : isShelf ? shelfStatus : 'ready'

  function card(book: DiscoverBook) {
    return <article className="dc-book" key={book.key}>
      <button className="dc-book-open" onClick={() => void openDetails(book)} title={book.title}>
        <span className="enh-cover-btn dc-cover">
          <span aria-hidden="true" className="enh-cover-fallback">{initials(book.title)}</span>
          {book.coverId && <Cover id={book.coverId} />}
          <span className="enh-spine" />
        </span>
        <strong className="enh-book-title">{book.title}</strong>
        <span className="enh-book-author">{book.author || 'Unknown author'}</span>
        {book.reason && <span className="dc-reco-reason">{book.reason}</span>}
      </button>
      <button className={`dc-save${saved.has(book.key) ? ' is-saved' : ''}`}
        aria-label={`${saved.has(book.key) ? 'Remove from' : 'Add to'} wishlist: ${book.title}`}
        aria-pressed={saved.has(book.key)} onClick={() => void toggleWishlist(book)}>
        {saved.has(book.key) ? <Check size={15} /> : <Bookmark size={15} />}
      </button>
    </article>
  }

  return <main className="library dc">
    <header className="library-header">
      <div className="brand"><BrandMark /><span className="brand-name">zreader</span></div>
      <div className="library-actions">
        <button className="btn ghost" onClick={onBack}>
          <ArrowLeft size={15} /> <span className="btn-label">My library</span>
        </button>
        <button className="btn ghost icon-btn" onClick={() => setSettingsOpen(true)} title="Discover settings" aria-label="Discover settings">
          <SlidersHorizontal size={17} />
        </button>
      </div>
    </header>
    <div className="dc-scroll"><div className="dc-content">
      <div className="dc-hero">
        <div className="dc-hero-text">
          <p className="dc-eyebrow"><Compass size={14} /> Open Library catalog</p>
          <h1>Discover books</h1>
          <p className="dc-intro">Find your next read, save it to a wishlist, and keep your library exactly as it is.</p>
        </div>
        <div className="dc-switch">
          <button aria-pressed={tab === 'browse'} onClick={() => setTab('browse')}><Compass size={16} /> Browse</button>
          <button aria-pressed={tab === 'wishlist'} onClick={() => setTab('wishlist')}><Bookmark size={16} /> Wishlist · {wishlist.length}</button>
        </div>
      </div>

      {error && <div className="dc-error" role="alert">
        <span>{error}</span>
        <button className="btn ghost small" onClick={() => setError('')}>Dismiss</button>
      </div>}

      {tab === 'browse' && (
        <form className={`dc-search${searchMode === 'ai' ? ' is-ai' : ''}`} onSubmit={search}>
          <Search size={18} />
          <input type="search" aria-label={searchMode === 'ai' ? 'Describe a book' : 'Search Open Library'}
            placeholder={searchMode === 'ai'
              ? 'Describe what you want to read — try “cosy mystery in a small town”'
              : 'Search Open Library by title, author or subject'}
            maxLength={searchMode === 'ai' ? 2000 : 200} value={query}
            onChange={event => setQuery(event.target.value)} />
          <button type="button" className="dc-ai-toggle" aria-pressed={searchMode === 'ai'}
            title={searchMode === 'ai' ? 'Switch back to catalogue search' : 'Search with AI'}
            aria-label={searchMode === 'ai' ? 'Switch back to catalogue search' : 'Search with AI'}
            onClick={toggleAi}>
            <Sparkles size={17} />
          </button>
          <button className="btn primary" disabled={loading || !query.trim()}>
            {loading ? 'Looking…' : searchMode === 'ai' ? 'Ask AI' : 'Search'}
          </button>
        </form>
      )}
      {tab === 'browse' && searchMode === 'ai' && (
        <p className="dc-search-hint"><Sparkles size={13} /> AI turns your words into catalogue searches. Results still come from Open Library, never from the model’s memory.</p>
      )}
      {tab === 'browse' && notice && <p className="dc-status dc-notice" role="status">{notice}</p>}

      {tab === 'browse' && !searched && (
        <section className="dc-for-you" aria-labelledby="dc-for-you-title">
          <div className="dc-section-head">
            <h2 id="dc-for-you-title"><Sparkles size={18} /> For you</h2>
            {prefs.personalize && suggestions.length > 0 && <span className="dc-count">{suggestions.length} picks</span>}
          </div>
          {!booted ? <SkeletonGrid /> : !prefs.personalize ? (
            <div className="dc-callout">
              <div>
                <strong>Turn on personalized picks</strong>
                <p>Recommendations use the authors you read, your favorites, your wishlist and the books you mark “More like this”. Everything stays on your server.</p>
              </div>
              <button className="btn primary" onClick={() => void savePrefs({ ...prefs, personalize: true })}>Turn on</button>
            </div>
          ) : suggestStatus === 'loading' ? <SkeletonGrid /> : suggestions.length ? <>
            <p className="dc-status dc-reason">{recoReason}</p>
            <div className="dc-grid">{suggestions.map(card)}</div>
          </> : (
            <div className="dc-empty">
              <BookOpen size={26} />
              <p>{recoReason || 'No picks yet. Read or favorite a few books, then come back.'}</p>
            </div>
          )}
        </section>
      )}

      {tab === 'browse' ? (
        <section aria-labelledby="dc-browse-title">
          <div className="dc-section-head">
            <h2 id="dc-browse-title">{searched ? 'Search results' : 'Browse subjects'}</h2>
            {searched && books.length > 0 && <span className="dc-count">{books.length} {books.length === 1 ? 'book' : 'books'}</span>}
            {searched && <button className="btn ghost small" onClick={() => { setSearched(false); setNotice(''); setQuery('') }}>Back to browsing</button>}
          </div>
          <div className="dc-subjects" aria-label="Browse by subject">
            {SUBJECTS.map(name =>
              <button className={`chip${isShelf && subject === name ? ' active' : ''}`} key={name} disabled={loading}
                aria-pressed={isShelf && subject === name}
                onClick={() => { setSubject(name); setSearched(false); setNotice(''); setError(''); setQuery('') }}>{name}</button>)}
          </div>
          {browseStatus === 'loading' ? <SkeletonGrid /> :
            browseStatus === 'error' ? <div className="dc-error" role="alert">
              <span>Open Library is unavailable right now.</span>
              <button className="btn ghost small" onClick={() => setRetry(n => n + 1)}>Retry</button>
            </div> :
            visible.length ? <div className="dc-grid">{visible.map(card)}</div> :
            <div className="dc-empty"><BookOpen size={26} /><p>{searched ? 'No matching books. Try another title, author or subject.' : 'No books in this subject right now.'}</p></div>}
        </section>
      ) : (
        <section aria-labelledby="dc-wishlist-title">
          <div className="dc-section-head dc-results-head">
            <h2 id="dc-wishlist-title">Your wishlist</h2>
            {wishlist.length > 0 && <span className="dc-count">{wishlist.length} saved</span>}
          </div>
          {wishlist.length ? <div className="dc-grid">{visible.map(card)}</div> : (
            <div className="dc-empty">
              <Bookmark size={26} />
              <p>Save a book from Browse with its bookmark button and it will wait for you here.</p>
              <button className="btn ghost small" onClick={() => setTab('browse')}>Browse books</button>
            </div>
          )}
        </section>
      )}

      <footer className="dc-status dc-footer">Catalog and covers from <a href="https://openlibrary.org" target="_blank" rel="noreferrer">Open Library</a>. Saving a book here never downloads or imports it.</footer>
    </div></div>
    <BottomSheet open={settingsOpen} onClose={closeSettings} snapHeight={0.8} title="Discover settings">
      <div className="dc-sheet">
        {([
          ['personalize', 'Personalize For you', 'Use the authors, subjects, series and feedback in your library to rank Open Library picks.'],
          ['aiEnabled', 'Enable Discover AI', 'Use the provider configured in zreader.'],
          ['aiSearch', 'Search with AI', 'Send your description to your provider when you use the AI search toggle.'],
        ] as const).map(([key, label, hint]) => <label className="dc-setting" key={key}>
          <span><strong>{label}</strong><small>{hint}</small></span><input type="checkbox" checked={prefs[key]}
            disabled={key === 'aiSearch' && !prefs.aiEnabled}
            onChange={event => void savePrefs({ ...prefs, [key]: event.target.checked })} />
        </label>)}
        {feedback.length > 0 && <h3>Recommendation feedback</h3>}
        {feedback.map(item => <div className="dc-setting" key={item.book.key}>
          <span>{item.book.title}<small>{item.preference === 'hide' ? 'Hidden' : 'More like this'}</small></span>
          <button className="btn ghost" onClick={() => void vote(item.book, 'clear')}>Clear</button>
        </div>)}
        <button className="btn ghost" onClick={closeSettings}>Done</button>
      </div>
    </BottomSheet>
    <BottomSheet open={!!selected} onClose={closeDetails} snapHeight={0.85} title="Book details">
      {selected && <div className="dc-sheet">
        <div className="dc-detail-head">
          <div className="enh-cover-btn dc-cover"><span className="enh-cover-fallback">{initials(selected.title)}</span>{selected.coverId && <Cover id={selected.coverId} />}</div>
          <div><h2>{selected.title}</h2><p>{[selected.author, selected.year, selected.publisher].filter(Boolean).join(' · ')}</p>
            <button className="btn primary" onClick={() => void toggleWishlist(selected)}><Bookmark size={15} />{saved.has(selected.key) ? 'Remove from wishlist' : 'Save to wishlist'}</button>
          </div>
        </div>
        {detailsError ? <p role="alert">{detailsError}</p> : details ? <>
          <p className="dc-description">{details.description || 'No description available.'}</p>
          {details.subjects.length > 0 && <div className="dc-detail-subjects">{details.subjects.map(name => <span className="chip" key={name}>{name}</span>)}</div>}
        </> : <p className="dc-status" role="status">Loading details…</p>}
        <div className="dc-actions"><button className="btn ghost" onClick={() => void vote(selected, 'like')} aria-pressed={feedback.some(f => f.book.key === selected.key && f.preference === 'like')}><ThumbsUp size={15} /> More like this</button>
          <button className="btn ghost" onClick={() => void vote(selected, 'hide')} aria-pressed={hidden.has(selected.key)}><EyeOff size={15} /> Not interested</button></div>
        <a href={`https://openlibrary.org${selected.key}`} target="_blank" rel="noreferrer">Ratings and reviews <ExternalLink size={13} /></a>
        <button className="btn ghost" onClick={closeDetails}><ArrowLeft size={15} /> Back to books</button>
      </div>}
    </BottomSheet>
  </main>
}
