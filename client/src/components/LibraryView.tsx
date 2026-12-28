import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Compass, LayoutGrid, List, Check, ArrowUpDown, Plus, X, Rss, FolderOpen, PackageOpen, ArrowLeft, Folder, Home, Library, LibraryBig, BarChart3, Settings as SettingsIcon, Loader2, Ellipsis, SlidersHorizontal, HardDrive, Archive, Info } from 'lucide-react'
import { useBooks } from '../hooks/useBooks'
import { useCollections } from '../hooks/useCollections'
import { useTags } from '../hooks/useTags'
import { useOffline } from '../hooks/useOffline'
import { usePlatform } from '../hooks/usePlatform'
import { getBook, setCollectionBooks, addCollectionBook, removeCollectionBook, addTagBook, removeTagBook } from '../api'
import type { Book, BookStatus } from '../types'
import { pushBackHandler } from '../lib/backStack'
import { formatBytes } from '../lib/format'
import { MemoBookCard } from './BookCard'
import { MemoListBookRow } from './ListBookRow'
import { MemoGroupTile, groupStats } from './GroupTile'
import { GroupContextMenu } from './GroupContextMenu'
import { BookActionSheet } from './BookActionSheet'
import { UploadModal } from './UploadModal'
import { BookDetailDialog } from './BookDetailDialog'
import { BookContextMenu } from './BookContextMenu'
import { CollectionsManager } from './CollectionsManager'
import { StorageDialog } from './StorageDialog'
import { BackupDialog } from './BackupDialog'
import { OpdsDialog } from './OpdsDialog'
import { StatsDialog } from './StatsDialog'
import { AboutDialog } from './AboutDialog'
import { BrandMark } from './BrandMark'
import { WebdavDialog } from './WebdavDialog'
import { ImportDialog } from './ImportDialog'
import { BottomSheet } from './BottomSheet'
import { EnhancedLibrary } from './EnhancedLibrary'
import { useEnhancedLibrary } from '../lib/libraryPrefs'
import { useLibrary, type LibraryViewMode, type ShelfFilter, type SortKey, type GroupBy, type BookGroup } from '../hooks/useLibrary'
import { isUnreadBook } from '../lib/shelves'
import { haptic } from '../lib/haptics'

interface Props {
  onDiscover: () => void
  onOpen: (book: Book) => void
  recents?: string[]
  onOpenSettings: () => void
  onCloseSettings?: () => void
  settingsOpen?: boolean
}

const SHELVES: { id: ShelfFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'recent', label: 'Recent' },
  { id: 'reading', label: 'Reading' },
  { id: 'paused', label: 'Paused' },
  { id: 'completed', label: 'Completed' },
  { id: 'unread', label: 'Unread' },
  { id: 'favorites', label: 'Favorites' },
]

const SORTS: { id: SortKey; label: string }[] = [
  { id: 'opened', label: 'Recently read' },
  { id: 'added', label: 'Date added' },
  { id: 'title', label: 'Title' },
  { id: 'author', label: 'Author' },
  { id: 'progress', label: 'Progress' },
]

const GROUP_BYS: { id: GroupBy; label: string }[] = [
  { id: 'none', label: 'No grouping' },
  { id: 'series', label: 'By series' },
  { id: 'author', label: 'By author' },
]

export function LibraryView({ onDiscover, onOpen, recents = [], onOpenSettings, onCloseSettings, settingsOpen = false }: Props) {
  const { books, loading, error, refresh: refreshBooks, remove, addBook, update } = useBooks()
  const offline = useOffline()
  const collectionsHook = useCollections()
  const { collections, refresh: refreshCollections } = collectionsHook
  const tagsHook = useTags()
  const { tags, refresh: refreshTags } = tagsHook
  const [uploading, setUploading] = useState(false)
  const [dropFiles, setDropFiles] = useState<File[]>([])
  const [dragOver, setDragOver] = useState(false)
  // dragenter/leave fire for every child the pointer crosses, so a naive
  // boolean flickers the drop hint as you move over the grid — count depth
  const dragDepth = useRef(0)
  const [detailBook, setDetailBook] = useState<Book | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [collectionFilter, setCollectionFilter] = useState<string>('')
  const [managerOpen, setManagerOpen] = useState(false)
  const [pendingBulkCollection, setPendingBulkCollection] = useState(false)
  const [storageOpen, setStorageOpen] = useState(false)
  const [backupOpen, setBackupOpen] = useState(false)
  const [opdsOpen, setOpdsOpen] = useState(false)
  const [webdavOpen, setWebdavOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const { isMobile } = usePlatform()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)

  // command palette events (Ctrl+K)
  useEffect(() => {
    const open = (kind: 'addbook' | 'opds' | 'backup' | 'stats') => {
      if (kind === 'addbook') { setDropFiles([]); setUploading(true) }
      else if (kind === 'opds') setOpdsOpen(true)
      else if (kind === 'backup') setBackupOpen(true)
      else setStatsOpen(true)
    }
    const onAdd = () => open('addbook')
    const onOpds = () => open('opds')
    const onBackup = () => open('backup')
    const onStats = () => open('stats')
    document.addEventListener('zr:addbook', onAdd)
    document.addEventListener('zr:opds', onOpds)
    document.addEventListener('zr:backup', onBackup)
    document.addEventListener('zr:stats', onStats)
    return () => {
      document.removeEventListener('zr:addbook', onAdd)
      document.removeEventListener('zr:opds', onOpds)
      document.removeEventListener('zr:backup', onBackup)
      document.removeEventListener('zr:stats', onStats)
    }
  }, [])
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<{ x: number; y: number; book: Book } | null>(null)
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number; group: BookGroup } | null>(null)
  const [sheetBook, setSheetBook] = useState<Book | null>(null)
  const [sheetGroup, setSheetGroup] = useState<BookGroup | null>(null)
  const [mobileTab, setMobileTab] = useState<'books' | 'collections' | 'stats' | 'settings'>('books')
  const inputRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLElement>(null)

  const lib = useLibrary(books, collectionFilter || null, recents)

  useEffect(() => {
    if (!settingsOpen && mobileTab === 'settings') {
      setMobileTab('books')
    }
  }, [settingsOpen, mobileTab])

  // Android back in the library: close the topmost dialog/sheet instead of
  // leaving the app (BackSheet/ReaderView push their own handlers)
  useEffect(() => {
    return pushBackHandler(() => {
      if (moreOpen) { setMoreOpen(false); return true }
      if (filtersOpen) { setFiltersOpen(false); return true }
      if (sheetBook) { setSheetBook(null); return true }
      if (sheetGroup) { setSheetGroup(null); return true }
      if (menu) { setMenu(null); return true }
      if (groupMenu) { setGroupMenu(null); return true }
      if (detailBook) { setDetailBook(null); return true }
      if (managerOpen) { setManagerOpen(false); setPendingBulkCollection(false); setMobileTab('books'); return true }
      if (storageOpen) { setStorageOpen(false); return true }
      if (backupOpen) { setBackupOpen(false); return true }
      if (opdsOpen) { setOpdsOpen(false); return true }
      if (webdavOpen) { setWebdavOpen(false); return true }
      if (importOpen) { setImportOpen(false); return true }
      if (statsOpen) { setStatsOpen(false); setMobileTab('books'); return true }
      if (uploading) { setDropFiles([]); setUploading(false); return true }
      if (selectMode) { exitSelect(); return true }
      return false
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreOpen, filtersOpen, sheetBook, sheetGroup, menu, groupMenu, detailBook, managerOpen,
    storageOpen, backupOpen, opdsOpen, webdavOpen, importOpen, statsOpen, uploading, selectMode])

  const refreshAll = useCallback(() => {
    void refreshBooks()
    void refreshCollections()
    void refreshTags()
  }, [refreshBooks, refreshCollections, refreshTags])

  // pull-to-refresh on touch (Android damping 0.5, iOS 0.35 — Readest port).
  // React's touch handlers are passive, so attach native listeners. The drag
  // transform is written straight to the DOM (no re-render per touchmove —
  // the old setPull-per-frame reconciled the ENTIRE library at 60-120Hz);
  // React state only tracks the small pull indicator + threshold.
  const [pull, setPull] = useState(0)
  const pullRef = useRef(0)
  const pullStart = useRef<number | null>(null)
  const pullShown = useRef(0)
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const applyPull = (px: number) => {
      pullRef.current = px
      el.style.transform = px > 0 ? `translateY(${px}px)` : ''
      // re-render only the indicator, and only when its step actually changed
      const step = px > 70 ? 2 : px > 0 ? 1 : 0
      if (step !== pullShown.current) {
        pullShown.current = step
        setPull(px > 0 ? px : 0)
      }
    }
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || el.scrollTop > 0) return
      pullStart.current = e.touches[0]!.clientY
    }
    const onMove = (e: TouchEvent) => {
      if (pullStart.current == null) return
      const dy = e.touches[0]!.clientY - pullStart.current
      if (dy <= 0) {
        pullStart.current = null
        applyPull(0)
        return
      }
      const damped = Math.min(120, dy * 0.5)
      applyPull(damped)
      if (damped > 0) e.preventDefault()
    }
    const onEnd = () => {
      const p = pullRef.current
      pullStart.current = null
      applyPull(0)
      if (p > 70) refreshAll()
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
    }
  }, [refreshAll])

  const openUpload = useCallback((files: FileList | File[] | File | null | undefined) => {
    const selected = files instanceof File ? [files] : files ? Array.from(files) : []
    setDropFiles(selected)
    setUploading(true)
  }, [])

  const openDetail = useCallback(async (book: Book) => {
    setDetailLoading(true)
    try {
      const fresh = await getBook(book.id)
      setDetailBook(fresh)
    } catch {
      setDetailBook(book)
    } finally {
      setDetailLoading(false)
    }
  }, [])

  const toggleFavorite = useCallback(async (book: Book) => {
    try {
      const updated = await update(book.id, { favorite: !book.favorite })
      setDetailBook(prev => prev && prev.id === updated.id ? updated : prev)
    } catch (err) {
      console.warn('favorite toggle failed', err)
    }
  }, [update])

  const toggleSelect = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const toggleSelectGroup = useCallback((group: BookGroup) => {
    // read the live selection through a ref — depending on [selected] would
    // recreate this callback on every selection change and break MemoGroupTile
    // exactly when select-mode needs memoization most
    const ids = group.books.map(b => b.id)
    const all = ids.every(id => selectedRef.current.has(id))
    setSelected(prev => {
      const next = new Set(prev)
      if (all) ids.forEach(id => next.delete(id))
      else ids.forEach(id => next.add(id))
      return next
    })
  }, [])
  const selectedRef = useRef(selected)
  useEffect(() => { selectedRef.current = selected }, [selected])

  // stable group callbacks — inline arrows in the grid/list maps recreated
  // per render and defeated MemoGroupTile even when nothing changed.
  // (setActiveGroupName is a bare React setter: stable across renders.)
  const openGroup = useCallback((g: BookGroup) => lib.setActiveGroupName(g.name),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [])
  const groupContextMenu = useCallback((g: BookGroup, e: React.MouseEvent) => {
    if (window.matchMedia('(max-width: 880px)').matches) setSheetGroup(g)
    else setGroupMenu({ x: e.clientX, y: e.clientY, group: g })
  }, [])

  const exitSelect = useCallback(() => {
    setSelectMode(false)
    setSelected(new Set())
  }, [])

  // deleting a book also leaves collection/tag member counts stale in the
  // CollectionsManager — refresh them alongside the books list
  const removeBook = useCallback(async (id: string) => {
    await remove(id)
    void refreshCollections()
    void refreshTags()
  }, [remove, refreshCollections, refreshTags])

  const bulkDelete = useCallback(async () => {
    const ids = [...selected]
    if (!ids.length) return
    if (!confirm(`Remove ${ids.length} book${ids.length > 1 ? 's' : ''} from the library?`)) return
    for (const id of ids) {
      try { await remove(id) } catch { /* continue */ }
    }
    void refreshCollections()
    void refreshTags()
    exitSelect()
  }, [selected, remove, exitSelect, refreshCollections, refreshTags])

  const bulkAddToCollection = useCallback(async (collectionId: string) => {
    const ids = [...selected]
    if (!collectionId || !ids.length) return
    const existing = new Set<string>()
    for (const book of books) {
      if (book.collections.includes(collectionId)) existing.add(book.id)
    }
    await setCollectionBooks(collectionId, [...existing, ...ids])
    refreshAll()
    exitSelect()
  }, [selected, books, refreshAll, exitSelect])

  const toggleInCollection = useCallback(async (book: Book, collectionId: string) => {
    try {
      const remove = book.collections.includes(collectionId)
      if (remove) await removeCollectionBook(collectionId, book.id)
      else await addCollectionBook(collectionId, book.id)
      const collections = remove
        ? book.collections.filter(c => c !== collectionId)
        : [...book.collections, collectionId]
      setDetailBook(prev => prev && prev.id === book.id ? { ...prev, collections } : prev)
      refreshAll()
    } catch (err) {
      console.warn('collection toggle failed', err)
    }
  }, [refreshAll])

  const toggleInTag = useCallback(async (book: Book, tagId: string) => {
    try {
      const remove = book.tags.includes(tagId)
      if (remove) await removeTagBook(tagId, book.id)
      else await addTagBook(tagId, book.id)
      const tags = remove
        ? book.tags.filter(t => t !== tagId)
        : [...book.tags, tagId]
      setDetailBook(prev => prev && prev.id === book.id ? { ...prev, tags } : prev)
      refreshAll()
    } catch (err) {
      console.warn('tag toggle failed', err)
    }
  }, [refreshAll])

  const setStatus = useCallback(async (book: Book, status: BookStatus | null) => {
    try {
      const updated = await update(book.id, { status })
      setDetailBook(prev => prev && prev.id === updated.id ? updated : prev)
    } catch (err) {
      console.warn('status update failed', err)
    }
  }, [update])

  const openContextMenu = useCallback((book: Book, e: React.MouseEvent) => {
    // phones have no right-click — long-press gets a bottom sheet instead
    if (window.matchMedia('(max-width: 880px)').matches) {
      setSheetBook(book)
      return
    }
    setMenu({ x: e.clientX, y: e.clientY, book })
  }, [])

  const menuSelect = useCallback(() => {
    // the menu may have closed before this runs (back-key, tap-outside) —
    // a non-null assertion here used to throw. Snapshot the book id instead.
    const bookId = menu?.book.id
    if (!bookId) return
    if (!selectMode) setSelectMode(true)
    setSelected(prev => new Set(prev).add(bookId))
  }, [selectMode, menu])

  const totalSize = useMemo(() => books.reduce((sum, b) => sum + b.size, 0), [books])
  const unreadCount = useMemo(
    // the same rule the Unread shelf uses, so the header count can never
    // disagree with what the shelf shows (explicit statuses win there)
    () => books.filter(isUnreadBook).length,
    [books])

  // any filter state differing from the defaults lights up the mobile
  // Filters pill (its sheet owns sort/group/collections/dedupe on phones)
  const filtersActive = useMemo(
    () => collectionFilter !== '' || lib.sortKey !== 'opened' || lib.sortDesc !== true
      || lib.groupBy !== 'none' || lib.dedupe,
    [collectionFilter, lib.sortKey, lib.sortDesc, lib.groupBy, lib.dedupe],
  )

  const viewToggles: { id: LibraryViewMode; icon: typeof LayoutGrid; label: string }[] = [
    { id: 'grid', icon: LayoutGrid, label: 'Grid view' },
    { id: 'list', icon: List, label: 'List view' },
  ]

  // the enhanced ("real library") home is opt-in and strictly replaces the
  // classic body only while browsing: search, group drill-downs, select mode
  // and any shelf filter fall back to the classic views where they belong
  const [enhanced, setEnhanced] = useEnhancedLibrary()
  const enhancedView = enhanced && !selectMode && !lib.query
    && !lib.activeGroup && lib.shelf === 'all'
  const selectView = (id: LibraryViewMode) => {
    if (enhancedView) setEnhanced(false)
    lib.setViewMode(id)
  }

  return (
    <div
      className={`library ${dragOver ? 'drag-over' : ''}`}
      onDragEnter={e => { e.preventDefault(); dragDepth.current++; if (dragDepth.current === 1) setDragOver(true) }}
      onDragOver={e => { e.preventDefault() }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragOver(false)
      }}
      onDrop={e => {
        e.preventDefault()
        dragDepth.current = 0
        setDragOver(false)
        openUpload(e.dataTransfer.files)
      }}
    >
      <header className="library-header">
        {isMobile ? (
          <>
            <div className="brand">
              <BrandMark />
              <span className="brand-name">zreader</span>
            </div>
            {(offline.offline || offline.pendingSync > 0) && (
              <div className={`connect-error offline-banner${offline.offline ? ' is-offline' : ''}`} role="status">
                {offline.offline ? (
                  <span>Offline — reading from cached books</span>
                ) : (
                  <span>Syncing {offline.pendingSync} offline change{offline.pendingSync === 1 ? '' : 's'}…</span>
                )}
              </div>
            )}
            {error && (
              <div className="connect-error" role="alert">
                <span>Can't reach your server — check that it's running:</span>
                <code>{error}</code>
                <button className="btn ghost small" onClick={() => void refreshBooks()}>Try again</button>
              </div>
            )}
            <div className="library-actions">
              <button className="btn ghost icon-btn" onClick={onDiscover} title="Discover books" aria-label="Discover books">
                <Compass size={17} />
              </button>
              <button className="btn ghost icon-btn" onClick={() => setAboutOpen(true)} title="About zreader" aria-label="About zreader">
                <Info size={17} />
              </button>
              <button className="btn ghost icon-btn" onClick={() => setMoreOpen(true)} title="More library tools" aria-label="More library tools">
                <Ellipsis size={19} />
              </button>
              <button className="btn primary" onClick={() => openUpload(null)}>
                <Plus size={16} /> <span className="btn-label">Add</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="brand">
              <BrandMark />
              <span className="brand-name">zreader</span>
            </div>
            <div className="library-actions">
              {(offline.offline || offline.pendingSync > 0) && (
                <div className={`connect-error offline-banner${offline.offline ? ' is-offline' : ''}`} role="status">
                  {offline.offline ? (
                    <span>Offline — reading from cached books</span>
                  ) : (
                    <span>Syncing {offline.pendingSync} offline change{offline.pendingSync === 1 ? '' : 's'}…</span>
                  )}
                </div>
              )}
              {error && (
                <div className="connect-error" role="alert">
                  <span>Can't reach your server — check that it's running:</span>
                  <code>{error}</code>
                  <button className="btn ghost small" onClick={() => void refreshBooks()}>Try again</button>
                </div>
              )}
              {books.length > 0 && (
                <span className="count-text">
                  {books.length} {books.length === 1 ? 'book' : 'books'}
                  {unreadCount > 0 && ` · ${unreadCount} unread`}
                </span>
              )}
              <button className="btn ghost" onClick={onDiscover}>
                <Compass size={15} /> <span className="btn-label">Discover</span>
              </button>
              <button className="btn ghost icon-btn" onClick={onOpenSettings} title="Settings" aria-label="Settings">
                <SettingsIcon size={17} />
              </button>
              <button className="btn ghost icon-btn" onClick={() => setAboutOpen(true)} title="About zreader" aria-label="About zreader">
                <Info size={17} />
              </button>
              <button className="btn ghost" onClick={() => setOpdsOpen(true)}>
                <Rss size={15} /> <span className="btn-label">OPDS</span>
              </button>
              <button className="btn ghost" onClick={() => setWebdavOpen(true)}>
                <FolderOpen size={15} /> <span className="btn-label">WebDAV</span>
              </button>
              <button className="btn ghost" onClick={() => setImportOpen(true)} title="Import from a Readest export" aria-label="Import from Readest">
                <PackageOpen size={15} /> <span className="btn-label">Import</span>
              </button>
              <button className="btn primary" onClick={() => openUpload(null)}>
                <Plus size={15} /> <span className="btn-label">Add books</span>
              </button>
            </div>
          </>
        )}
      </header>

      {books.length > 0 && (isMobile ? (
        <div className="library-toolbar mobile-lib-toolbar">
          <input
            className="library-search"
            type="search"
            placeholder="Search title, author, series…"
            aria-label="Search library"
            value={lib.query}
            onChange={e => lib.setQuery(e.target.value)}
          />
          <div className="shelf-chips">
            {collectionFilter && (
              <button className="chip active" onClick={() => setCollectionFilter('')} title="Clear collection filter" aria-label="Clear collection filter">
                <Library size={12} />
                {collections.find(c => c.id === collectionFilter)?.name ?? 'Collection'}
                <X size={12} />
              </button>
            )}
            {SHELVES.map(s => (
              <button key={s.id}
                className={`chip${lib.shelf === s.id && !collectionFilter ? ' active' : ''}`}
                onClick={() => { haptic(6); lib.setShelf(s.id); setCollectionFilter('') }}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="mobile-toolbar-actions">
            <button className={`chip filters-chip${filtersActive ? ' active' : ''}`}
              onClick={() => { haptic(6); setFiltersOpen(true) }}
              title="Sort, group, collections and dedupe" aria-label="Filters">
              <SlidersHorizontal size={14} />
              <span>Filters</span>
              {filtersActive && <span className="filters-dot" aria-hidden />}
            </button>
            <span className="mobile-count">{lib.visible.length} shown</span>
            <div className="view-toggle">
              {viewToggles.map(v => (
                <button key={v.id}
                  className={!enhancedView && lib.viewMode === v.id ? 'active' : ''}
                  onClick={() => selectView(v.id)}
                  title={v.label}
                  aria-label={v.label}
                >
                  {(() => { const Ico = v.icon; return <Ico size={15} /> })()}
                </button>
              ))}
              <button
                className={enhancedView ? 'active' : ''}
                onClick={() => { haptic(6); setEnhanced(!enhancedView) }}
                title="Enhanced library view (shelves)"
                aria-label="Enhanced library view"
              >
                <LibraryBig size={15} />
              </button>
            </div>
            <button
              className={`sort-dir${selectMode ? ' select-on' : ''}`}
              onClick={() => selectMode ? exitSelect() : setSelectMode(true)}
              title={selectMode ? 'Exit selection' : 'Select books'}
              aria-label={selectMode ? 'Exit selection' : 'Select books'}
            >
              {selectMode ? <X size={15} /> : <Check size={15} />}
            </button>
          </div>
        </div>
      ) : (
        <div className="library-toolbar">
          <input
            className="library-search"
            type="search"
            placeholder="Search title, author, series…"
            aria-label="Search library"
            value={lib.query}
            onChange={e => lib.setQuery(e.target.value)}
          />
          <div className="shelf-chips">
            {SHELVES.map(s => (
              <button key={s.id}
                className={`chip${lib.shelf === s.id && !collectionFilter ? ' active' : ''}`}
                onClick={() => { lib.setShelf(s.id); setCollectionFilter('') }}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="toolbar-right">
            <select
              className="sort-select"
              value={collectionFilter}
              onChange={e => {
                if (e.target.value === '__manage__') {
                  setManagerOpen(true)
                  e.target.value = ''
                } else {
                  setCollectionFilter(e.target.value)
                }
              }}
              title="Collections"
              aria-label="Filter by collection"
            >
              <option value="">{collections.length ? 'Collections…' : 'Collections (none yet)'}</option>
              {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value="__manage__">Manage collections…</option>
            </select>
            <button
              className={`sort-dir${selectMode ? ' select-on' : ''}`}
              onClick={() => selectMode ? exitSelect() : setSelectMode(true)}
              title={selectMode ? 'Exit selection' : 'Select books'}
              aria-label={selectMode ? 'Exit selection' : 'Select books'}
            >
              {selectMode ? <X size={14} /> : <Check size={14} />}
            </button>
            <select
              className="sort-select"
              value={lib.groupBy}
              onChange={e => lib.setGroupBy(e.target.value as GroupBy)}
              title={lib.shelf === 'recent'
                ? 'Grouping is off on the Recent shelf'
                : 'Group books by series or author'}
              disabled={lib.shelf === 'recent'}
              aria-label="Group books by"
              hidden={enhancedView}
            >
              {GROUP_BYS.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
            </select>
            <select
              className="sort-select"
              value={lib.sortKey}
              onChange={e => lib.setSortKey(e.target.value as SortKey)}
              title="Sort by"
              aria-label="Sort books by"
            >
              {SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <button
              className={`sort-dir${lib.sortDesc ? '' : ' flipped'}`}
              onClick={() => lib.setSortDesc(v => !v)}
              title={lib.sortDesc
                ? (lib.sortKey === 'added' || lib.sortKey === 'progress' || lib.sortKey === 'opened' ? 'Newest first' : 'A→Z')
                : (lib.sortKey === 'added' || lib.sortKey === 'progress' || lib.sortKey === 'opened' ? 'Oldest first' : 'Z→A')}
              aria-label="Toggle sort direction"
            >
              <ArrowUpDown size={14} />
            </button>
            <button
              className={`chip${lib.dedupe ? ' active' : ''}`}
              onClick={() => lib.setDedupe(v => !v)}
              title="Hide duplicate titles"
            >
              Dedupe
            </button>
            <div className="view-toggle">
              {viewToggles.map(v => (
                <button key={v.id}
                  className={!enhancedView && lib.viewMode === v.id ? 'active' : ''}
                  onClick={() => selectView(v.id)}
                  title={v.label}
                  aria-label={v.label}
                >
                  {(() => { const Ico = v.icon; return <Ico size={15} /> })()}
                </button>
              ))}
              <button
                className={enhancedView ? 'active' : ''}
                onClick={() => setEnhanced(!enhancedView)}
                title="Enhanced library view (shelves)"
                aria-label="Enhanced library view"
              >
                <LibraryBig size={15} />
              </button>
            </div>
          </div>
        </div>
      ))}

      <input
        ref={inputRef}
        type="file"
        accept=".epub,.txt"
        multiple
        hidden
        onChange={e => {
          openUpload(e.target.files)
          e.target.value = ''
        }}
      />

      <main className="library-body" ref={bodyRef}>
        {pull > 0 && (
          <div className="pull-indicator" style={{ opacity: Math.min(1, pull / 70) }}>
            <Loader2 size={18} className={pull > 70 ? 'spin' : ''} />
            <span>{pull > 70 ? 'Release to refresh' : 'Pull to refresh'}</span>
          </div>
        )}
        {loading
          ? <div className="empty-state">Loading library…</div>
          : error && books.length === 0
            ? (
              <div className="empty-state">
                <h2>Couldn&apos;t load your library</h2>
                <p>{error}</p>
                <div className="onboard-actions">
                  <button className="btn primary" onClick={() => void refreshBooks()}>
                    Try again
                  </button>
                </div>
              </div>
            )
            : books.length === 0
            ? (
              <div className="empty-state">
                <h2>Your library is empty</h2>
                <p>Add your first book — EPUB or TXT — to start reading.</p>
                <div className="onboard-actions">
                  <button className="btn primary"
                    onClick={() => inputRef.current?.click()}>Add books</button>
                  <button className="btn ghost" onClick={() => setOpdsOpen(true)}>
                    <Rss size={15} /> OPDS catalog
                  </button>
                </div>
                <p className="theme-note">
                  Tip: drag &amp; drop a book file anywhere on this page, or press
                  Ctrl+K for commands.
                </p>
              </div>
            )
            : lib.visible.length === 0
              ? (
                <div className="empty-state">
                  <h2>Nothing matches</h2>
                  <p>Try a different search, shelf, or collection.</p>
                  <div className="onboard-actions">
                    <button className="btn ghost" onClick={() => {
                      lib.setQuery('')
                      lib.setShelf('all')
                      setCollectionFilter('')
                    }}>Clear search &amp; filters</button>
                  </div>
                </div>
              )
              : (
                <>
                  {lib.activeGroup && (() => {
                    const stats = groupStats(lib.activeGroup.books)
                    const bits = [
                      `${lib.activeGroup.books.length} ${lib.activeGroup.books.length === 1 ? 'book' : 'books'}`,
                      stats.finished > 0 ? `${stats.finished} finished` : null,
                      stats.reading > 0 ? `${stats.reading} reading` : null,
                    ].filter(Boolean)
                    return (
                      <div className="group-header">
                        <button className="btn ghost" onClick={() => lib.setActiveGroupName(null)}
                          title="Back to all books" aria-label="Back to all books">
                          <ArrowLeft size={16} />
                        </button>
                        <Folder size={15} />
                        <span className="group-header-kind">{lib.groupBy === 'series' ? 'Series' : 'Author'}</span>
                        <span className="group-header-name">{lib.activeGroup.name}</span>
                        <span className="group-header-count">{bits.join(' · ')}</span>
                        {stats.progress > 0 && (
                          <span className="group-progress group-header-progress" aria-hidden="true">
                            <span style={{ width: `${Math.round(stats.progress * 100)}%` }} />
                          </span>
                        )}
                      </div>
                    )
                  })()}
                  {enhancedView ? (
                    <EnhancedLibrary
                      books={lib.visible}
                      onOpen={onOpen}
                      onDetails={openDetail}
                      offlineCachedIds={offline.cachedIds}
                    />
                  ) : lib.viewMode === 'grid' ? (
                    <div className="book-grid">
                      {(lib.activeGroup ? lib.activeGroup.books : lib.groups ?? lib.visible).map(item => {
                        if ('books' in item) {
                          const ids = item.books.map(b => b.id)
                          return (
                            <MemoGroupTile key={item.id} group={item} mode="grid"
                              selectable={selectMode}
                              selectedAll={ids.length > 0 && ids.every(id => selected.has(id))}
                              selectedSome={!ids.every(id => selected.has(id)) && ids.some(id => selected.has(id))}
                              onToggleSelect={toggleSelectGroup}
                              onOpen={openGroup}
                              onContextMenu={groupContextMenu} />
                          )
                        }
                        return (
                          <MemoBookCard key={item.id} book={item}
                            offlineCached={offline.cachedIds.has(item.id)}
                            selectable={selectMode}
                            selected={selected.has(item.id)}
                            onToggleSelect={toggleSelect}
                            onOpen={onOpen}
                            onInfo={openDetail}
                            onToggleFavorite={toggleFavorite}
                            onDelete={removeBook}
                            onContextMenu={openContextMenu} />
                        )
                      })}
                    </div>
                  ) : (
                    <div className="book-list">
                      {(lib.activeGroup ? lib.activeGroup.books : lib.groups ?? lib.visible).map(item => {
                        if ('books' in item) {
                          const ids = item.books.map(b => b.id)
                          return (
                            <MemoGroupTile key={item.id} group={item} mode="list"
                              selectable={selectMode}
                              selectedAll={ids.length > 0 && ids.every(id => selected.has(id))}
                              selectedSome={!ids.every(id => selected.has(id)) && ids.some(id => selected.has(id))}
                              onToggleSelect={toggleSelectGroup}
                              onOpen={openGroup}
                              onContextMenu={groupContextMenu} />
                          )
                        }
                        return (
                          <MemoListBookRow key={item.id} book={item}
                            selectable={selectMode}
                            selected={selected.has(item.id)}
                            onToggleSelect={toggleSelect}
                            onOpen={onOpen}
                            onInfo={openDetail}
                            onToggleFavorite={toggleFavorite}
                            onDelete={removeBook}
                            onContextMenu={openContextMenu} />
                        )
                      })}
                    </div>
                  )}
                </>
              )}
      </main>

      {books.length > 0 && (
        <footer className="library-stats">
          {lib.visible.length} shown · {formatBytes(totalSize)} total ·{' '}
          <button className="stats-link" onClick={() => setStorageOpen(true)}>Storage</button>
          {' · '}
          <button className="stats-link" onClick={() => setBackupOpen(true)}>Backup</button>
          {' · '}
          <button className="stats-link" onClick={() => setStatsOpen(true)}>Stats</button>
          {lib.dedupe && ' · dedupe on'}
        </footer>
      )}

      {selectMode && selected.size > 0 && (
        <div className="bulk-bar">
          <span className="bulk-count">{selected.size} selected</span>
          <select
            className="sort-select"
            defaultValue=""
            aria-label="Add selected books to a collection"
            onChange={e => {
              const v = e.target.value
              if (v === '__new__') {
                // remember the pending selection: when the manager creates
                // the new collection, add the selected books to it
                setPendingBulkCollection(true)
                setManagerOpen(true)
              } else if (v) {
                void bulkAddToCollection(v)
              }
              e.target.value = ''
            }}
          >
            <option value="" disabled>Add to collection…</option>
            {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value="__new__">New collection…</option>
          </select>
          <select
            className="sort-select"
            defaultValue=""
            aria-label="Set status for selected books"
            onChange={e => {
              const v = e.target.value
              if (v !== '') {
                const ids = [...selected]
                // await the updates BEFORE refreshing, or the refresh lands
                // first and the shelf visibly snaps back to stale state
                void (async () => {
                  await Promise.allSettled(ids.map(id => update(id, { status: v as BookStatus })))
                  void refreshBooks()
                })()
              }
              e.target.value = ''
            }}
          >
            <option value="" disabled>Set status…</option>
            <option value="reading">Reading</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
            <option value="unread">Not started</option>
          </select>
          <button className="btn ghost small danger-btn" onClick={() => void bulkDelete()}>Delete</button>
          <button className="btn ghost small" onClick={exitSelect}>Done</button>
        </div>
      )}

      <div className="drag-hint">
        Drop a book file anywhere to upload
      </div>

      {uploading && (
        <UploadModal initialFiles={dropFiles}
          onClose={() => { setDropFiles([]); setUploading(false) }}
          onAdded={newBooks => { newBooks.forEach(addBook) }} />
      )}

      {detailLoading && (
        <div className="loading-overlay" role="status" aria-label="Loading book details">
          <Loader2 size={22} className="spin" />
        </div>
      )}

      {detailBook && (
        <BookDetailDialog
          book={detailBook}
          collections={collections}
          tags={tags}
          onUpdate={update}
          onToggleFavorite={() => void toggleFavorite(detailBook)}
          onToggleCollection={(collectionId) => void toggleInCollection(detailBook, collectionId)}
          onToggleTag={(tagId) => void toggleInTag(detailBook, tagId)}
          onSetStatus={(status) => void setStatus(detailBook, status)}
          onManageCollections={() => setManagerOpen(true)}
          onChanged={() => void refreshBooks()}
          onOpen={book => { setDetailBook(null); onOpen(book) }}
          onClose={() => setDetailBook(null)}
        />
      )}

      {menu && (
        <BookContextMenu
          x={menu.x}
          y={menu.y}
          book={menu.book}
          offlineCached={offline.cachedIds.has(menu.book.id)}
          collections={collections}
          tags={tags}
          onOpen={() => onOpen(menu.book)}
          onSetStatus={status => void setStatus(menu.book, status)}
          onToggleCollection={id => void toggleInCollection(menu.book, id)}
          onToggleTag={id => void toggleInTag(menu.book, id)}
          onCreateTag={tagsHook.create}
          onManageCollections={() => setManagerOpen(true)}
          onToggleFavorite={() => void toggleFavorite(menu.book)}
          onToggleOffline={() => void offline.toggleOffline(menu.book.id)}
          onDetails={() => void openDetail(menu.book)}
          onSelect={menuSelect}
          onDelete={() => {
            if (confirm(`Remove "${menu.book.title}" from the library?`)) {
              void removeBook(menu.book.id)
            }
          }}
          onClose={() => setMenu(null)}
        />
      )}

      {groupMenu && (
        <GroupContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          group={groupMenu.group}
          onOpen={() => lib.setActiveGroupName(groupMenu.group.name)}
          onSelect={() => {
            toggleSelectGroup(groupMenu.group)
            if (!selectMode) setSelectMode(true)
          }}
          onClose={() => setGroupMenu(null)}
        />
      )}

      {sheetBook && (
        <BookActionSheet
          book={sheetBook}
          offlineCached={offline.cachedIds.has(sheetBook.id)}
          collections={collections}
          tags={tags}
          onOpen={() => onOpen(sheetBook)}
          onSetStatus={status => void setStatus(sheetBook, status)}
          onToggleCollection={id => void toggleInCollection(sheetBook, id)}
          onToggleTag={id => void toggleInTag(sheetBook, id)}
          onCreateTag={tagsHook.create}
          onManageCollections={() => setManagerOpen(true)}
          onToggleFavorite={() => void toggleFavorite(sheetBook)}
          onToggleOffline={() => void offline.toggleOffline(sheetBook.id)}
          onDetails={() => void openDetail(sheetBook)}
          onSelect={() => {
            if (!selectMode) setSelectMode(true)
            setSelected(prev => new Set(prev).add(sheetBook.id))
          }}
          onDelete={() => {
            if (confirm(`Remove "${sheetBook.title}" from the library?`)) {
              void removeBook(sheetBook.id)
            }
          }}
          onClose={() => setSheetBook(null)}
        />
      )}

      {sheetGroup && (
        <div className="sheet-backdrop" onClick={() => setSheetGroup(null)}>
          <div className="action-sheet" onClick={e => e.stopPropagation()}>
            <div className="sheet-handle" />
            <header className="sheet-header">
              <div className="sheet-title-wrap">
                <span className="sheet-book-title">{sheetGroup.name}</span>
                <span className="sheet-book-author">
                  {lib.groupBy === 'series' ? 'Series' : 'Author'} · {sheetGroup.books.length} books
                </span>
              </div>
              <button className="modal-close" onClick={() => setSheetGroup(null)} aria-label="Close"><X size={16} /></button>
            </header>
            <div className="sheet-body">
              <button className="sheet-row" onClick={() => { lib.setActiveGroupName(sheetGroup.name); setSheetGroup(null) }}>
                <span className="sheet-row-label">Open group</span>
              </button>
              <button className="sheet-row" onClick={() => {
                toggleSelectGroup(sheetGroup)
                if (!selectMode) setSelectMode(true)
                setSheetGroup(null)
              }}>
                <span className="sheet-row-label">Select all {sheetGroup.books.length} books</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {managerOpen && (
        <CollectionsManager
          collections={collections}
          tags={tags}
          onCreateCollection={async name => {
            const created = await collectionsHook.create(name)
            // a bulk-bar "New collection…" pending selection lands in the
            // freshly created collection automatically
            if (created && pendingBulkCollection && selected.size) {
              await setCollectionBooks(created.id, [...selected])
              void refreshBooks()
              exitSelect()
              setPendingBulkCollection(false)
            }
            return created
          }}
          onRenameCollection={collectionsHook.rename}
          onDeleteCollection={async id => {
            await collectionsHook.remove(id)
            setCollectionFilter(f => f === id ? '' : f)
            void refreshBooks()
          }}
          onCreateTag={tagsHook.create}
          onDeleteTag={async id => {
            await tagsHook.remove(id)
            void refreshBooks()
          }}
          onClose={() => { setManagerOpen(false); setPendingBulkCollection(false); setMobileTab('books') }}
        />
      )}

      {storageOpen && (
        <StorageDialog books={books} onClose={() => setStorageOpen(false)} />
      )}

      {backupOpen && (
        <BackupDialog
          onClose={() => setBackupOpen(false)}
          onRestored={() => {
            // restore swaps the whole DB — books, collections, tags all change
            void refreshBooks()
            void refreshCollections()
            void refreshTags()
            setCollectionFilter('')
            window.dispatchEvent(new Event('zr:restored'))
          }}
        />
      )}

      {opdsOpen && (
        <OpdsDialog
          onClose={() => setOpdsOpen(false)}
          onImported={() => void refreshBooks()}
        />
      )}

      {statsOpen && (
        <StatsDialog
          books={books}
          onClose={() => { setStatsOpen(false); setMobileTab('books') }}
        />
      )}

      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />

      {webdavOpen && (
        <WebdavDialog
          onClose={() => setWebdavOpen(false)}
          onImported={() => void refreshBooks()}
        />
      )}

      {importOpen && (
        <ImportDialog
          books={books}
          onClose={() => setImportOpen(false)}
          onImported={() => refreshAll()}
        />
      )}

      <BottomSheet open={filtersOpen} onClose={() => setFiltersOpen(false)} snapHeight={0.82} title="Filters">
        <div className="mobile-filters">
          <section className="filter-section">
            <h4 className="filter-section-title">Sort by</h4>
            <div className="filter-rows">
              {SORTS.map(s => {
                const active = lib.sortKey === s.id
                return (
                  <button key={s.id} className={`filter-row${active ? ' active' : ''}`}
                    onClick={() => { haptic(6); lib.setSortKey(s.id) }}>
                    <span>{s.label}</span>
                    {active && (
                      <span className="filter-row-value">
                        {(s.id === 'added' || s.id === 'progress' || s.id === 'opened')
                          ? (lib.sortDesc ? 'Newest' : 'Oldest')
                          : (lib.sortDesc ? 'Z → A' : 'A → Z')}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            <div className="filter-seg">
              {(lib.sortKey === 'added' || lib.sortKey === 'progress' || lib.sortKey === 'opened') ? (
                <>
                  <button className={lib.sortDesc ? 'active' : ''} onClick={() => lib.setSortDesc(true)}>Newest first</button>
                  <button className={!lib.sortDesc ? 'active' : ''} onClick={() => lib.setSortDesc(false)}>Oldest first</button>
                </>
              ) : (
                <>
                  <button className={!lib.sortDesc ? 'active' : ''} onClick={() => lib.setSortDesc(false)}>A → Z</button>
                  <button className={lib.sortDesc ? 'active' : ''} onClick={() => lib.setSortDesc(true)}>Z → A</button>
                </>
              )}
            </div>
          </section>

          <section className="filter-section" hidden={enhancedView}>
            <h4 className="filter-section-title">Group by</h4>
            <div className="filter-rows">
              {GROUP_BYS.map(g => {
                const active = lib.groupBy === g.id
                return (
                  <button key={g.id} className={`filter-row${active ? ' active' : ''}`}
                    disabled={lib.shelf === 'recent'}
                    onClick={() => { haptic(6); lib.setGroupBy(g.id) }}>
                    <span>{g.label}</span>
                    {active && <Check size={15} />}
                  </button>
                )
              })}
            </div>
            {lib.shelf === 'recent' && <p className="filter-note">Grouping is off on the Recent shelf.</p>}
            {enhancedView && <p className="filter-note">Grouping shapes the classic grid and list; the shelf home arranges itself.</p>}
          </section>

          <section className="filter-section">
            <h4 className="filter-section-title">Collections</h4>
            <div className="filter-rows">
              <button className={`filter-row${!collectionFilter ? ' active' : ''}`}
                onClick={() => { haptic(6); setCollectionFilter('') }}>
                <span>All books</span>
                {!collectionFilter && <Check size={15} />}
              </button>
              {collections.map(c => (
                <button key={c.id} className={`filter-row${collectionFilter === c.id ? ' active' : ''}`}
                  onClick={() => { haptic(6); setCollectionFilter(c.id) }}>
                  <span>{c.name}</span>
                  {collectionFilter === c.id && <Check size={15} />}
                </button>
              ))}
              <button className="filter-row filter-row-sub"
                onClick={() => { setFiltersOpen(false); setManagerOpen(true) }}>
                <span>Manage collections…</span>
              </button>
            </div>
          </section>

          <section className="filter-section">
            <h4 className="filter-section-title">View</h4>
            <div className="filter-seg">
              <button className={!enhancedView && lib.viewMode === 'grid' ? 'active' : ''}
                onClick={() => { haptic(6); selectView('grid') }}>Grid</button>
              <button className={!enhancedView && lib.viewMode === 'list' ? 'active' : ''}
                onClick={() => { haptic(6); selectView('list') }}>List</button>
              <button className={enhancedView ? 'active' : ''}
                onClick={() => { haptic(6); setEnhanced(true) }}>Shelves</button>
            </div>
            <label className="filter-switch-row">
              <span>Hide duplicate titles</span>
              <input type="checkbox" checked={lib.dedupe} onChange={e => lib.setDedupe(e.target.checked)} />
            </label>
          </section>
        </div>
      </BottomSheet>

      <BottomSheet open={moreOpen} onClose={() => setMoreOpen(false)} snapHeight={0.6} title="Library">
        <div className="more-sheet">
          <button className="sheet-row" onClick={() => { setMoreOpen(false); onDiscover() }}>
            <Compass size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Discover books</span>
          </button>
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setOpdsOpen(true) }}>
            <Rss size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Browse OPDS catalogs</span>
          </button>
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setWebdavOpen(true) }}>
            <FolderOpen size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Import from WebDAV folder</span>
          </button>
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setImportOpen(true) }}>
            <PackageOpen size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Import from Readest export</span>
          </button>
          <div className="sheet-sep" />
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setAboutOpen(true) }}>
            <Info size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">About zreader</span>
          </button>
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setStorageOpen(true) }}>
            <HardDrive size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Storage</span>
          </button>
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setBackupOpen(true) }}>
            <Archive size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Backup library</span>
          </button>
          <button className="sheet-row" onClick={() => { setMoreOpen(false); setStatsOpen(true) }}>
            <BarChart3 size={16} className="sheet-row-icon" />
            <span className="sheet-row-label">Reading stats</span>
          </button>
          <div className="sheet-sep" />
          <p className="more-sheet-foot">
            {books.length} {books.length === 1 ? 'book' : 'books'}
            {unreadCount > 0 && ` · ${unreadCount} unread`}
            {totalSize > 0 && ` · ${formatBytes(totalSize)}`}
          </p>
        </div>
      </BottomSheet>

      <nav className="mobile-tabs" aria-label="Library sections">
        {([
          ['books', Home, 'Books'],
          ['collections', Library, 'Collections'],
          ['stats', BarChart3, 'Stats'],
          ['settings', SettingsIcon, 'Settings'],
        ] as const).map(([id, Icon, label]) => (
          <button
            key={id}
            className={`mobile-tab${mobileTab === id ? ' active' : ''}`}
            onClick={() => {
              haptic(6)
              setMoreOpen(false)
              setFiltersOpen(false)
              setSheetBook(null)
              setSheetGroup(null)
              if (id === 'books') {
                setManagerOpen(false)
                setStatsOpen(false)
                onCloseSettings?.()
                setMobileTab('books')
              } else if (id === 'collections') {
                if (mobileTab === 'collections' && managerOpen) {
                  setManagerOpen(false)
                  setMobileTab('books')
                } else {
                  setStatsOpen(false)
                  onCloseSettings?.()
                  setManagerOpen(true)
                  setMobileTab('collections')
                }
              } else if (id === 'stats') {
                if (mobileTab === 'stats' && statsOpen) {
                  setStatsOpen(false)
                  setMobileTab('books')
                } else {
                  setManagerOpen(false)
                  onCloseSettings?.()
                  setStatsOpen(true)
                  setMobileTab('stats')
                }
              } else {
                if (mobileTab === 'settings' && settingsOpen) {
                  onCloseSettings?.()
                  setMobileTab('books')
                } else {
                  setManagerOpen(false)
                  setStatsOpen(false)
                  onOpenSettings()
                  setMobileTab('settings')
                }
              }
            }}
            aria-label={label}
            aria-current={mobileTab === id ? 'page' : undefined}
          >
            <Icon size={19} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
