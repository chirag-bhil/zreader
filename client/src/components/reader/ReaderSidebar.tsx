import { useEffect, useRef, useState } from 'react'
import { List, Search, NotebookPen, Bookmark as BookmarkIcon, Sparkles, X } from 'lucide-react'
import type { FolViewElement } from '../../lib/foliate'
import type { Annotation, Bookmark, BookNote } from '../../types'
import { useIsMobile } from '../../hooks/useIsMobile'
import { BottomSheet } from '../BottomSheet'
import { TocPanel } from './TocPanel'
import { SearchPanel } from './SearchPanel'
import { NotebookPanel } from './NotebookPanel'
import { BookmarksPanel } from './BookmarksPanel'
import { ChatPanel } from './ChatPanel'
import type { AiChatContext } from '../../api'

export type SidebarTab = 'toc' | 'search' | 'notes' | 'bookmarks' | 'characters' | 'assistant'

interface Props {
  view: FolViewElement
  tab: SidebarTab
  bookId: string
  /** current section index — passed to search so "Chapter" scope works */
  currentIndex?: number | null
  /** current reading-position CFI — notes panel scrolls to the nearest note */
  currentCfi?: string | null
  /** enter "paging through annotations" mode */
  onBrowse?: (cfis: string[], startCfi: string) => void
  onSelectTab: (tab: SidebarTab) => void
  onClose: () => void
  notebookLoading: boolean
  annotations: Annotation[]
  notes: BookNote[]
  bookmarks: Bookmark[]
  onOpenAnnotation: (a: Annotation) => void
  onRemoveAnnotation: (a: Annotation) => void
  onNoteAnnotation: (a: Annotation, note: string | null) => void
  onAddNote: (content: string) => void
  onUpdateNote: (id: string, content: string) => void
  onRemoveNote: (id: string) => void
  onOpenBookmark: (cfi: string) => void
  onRemoveBookmark: (id: string) => void
  showCharactersSidebar?: boolean
  showAiSidebar?: boolean
  assistant?: {
    bookId: string
    bookTitle: string
    initialContext?: AiChatContext | null
    getSelectionContext: () => AiChatContext | null
    getReaderContext: () => AiChatContext
    indexBook: (onProgress?: (done: number, total: number) => void) => Promise<void>
    onSaveNote: (content: string) => Promise<unknown> | unknown
    onConsumeInitialContext: () => void
    onOpenSettings: () => void
    onCiteJump?: (sectionIndex: number) => void
  }
  characters?: {
    currentSection: number
    language: string | null
    chapterLabel: (sectionIndex: number) => string
    onVoicesChanged: () => void
    ensureIndex: (onProgress?: (done: number, total: number) => void) => Promise<void>
    onAskAbout: (character: BookCharacter) => void
    onJumpToSection: (sectionIndex: number) => void
    onCastChanged: () => void
    bgState?: {
      working: boolean
      status: string | null
      quotaHit: boolean
      diagnostic: CharacterExtractionDiagnostic | null
      jobId: string | null
      percent: number | null
      done: number
      total: number
      chapter: string | null
      characters: number
      pacing: { waitMs: number; reason: string } | null
      paused: boolean
    }
    runBgExtraction?: (allowSpoilers: boolean, currentSection: number) => Promise<void>
    controlBgExtraction?: (action: 'pause' | 'resume' | 'stop') => Promise<void>
  }
}

import { Users } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { CharactersPanel } from './CharactersPanel'
import type { BookCharacter, CharacterExtractionDiagnostic } from '../../api'

const TABS: { id: SidebarTab; icon: LucideIcon; label: string }[] = [
  { id: 'toc', icon: List, label: 'Contents' },
  { id: 'search', icon: Search, label: 'Search' },
  { id: 'notes', icon: NotebookPen, label: 'Notes' },
  { id: 'bookmarks', icon: BookmarkIcon, label: 'Bookmarks' },
  { id: 'characters', icon: Users, label: 'Characters' },
  { id: 'assistant', icon: Sparkles, label: 'AI' },
]

const MIN_WIDTH = 260
const MAX_WIDTH = 640
const DEFAULT_WIDTH = 400

export function ReaderSidebar({
  view,
  tab,
  bookId,
  currentIndex,
  currentCfi,
  onBrowse,
  onSelectTab,
  onClose,
  notebookLoading,
  annotations,
  notes,
  bookmarks,
  onOpenAnnotation,
  onRemoveAnnotation,
  onNoteAnnotation,
  onAddNote,
  onUpdateNote,
  onRemoveNote,
  onOpenBookmark,
  onRemoveBookmark,
  showCharactersSidebar = true,
  showAiSidebar = true,
  assistant,
  characters,
}: Props) {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('zreader.sidebarWidth'))
      return saved >= MIN_WIDTH && saved <= MAX_WIDTH ? saved : DEFAULT_WIDTH
    } catch {
      return DEFAULT_WIDTH
    }
  })
  const widthRef = useRef(width)
  useEffect(() => { widthRef.current = width }, [width])

  // lazy-mount: a panel only renders once its tab has been opened, then
  // stays mounted (state preserved) — opening the sidebar on the Contents
  // tab must not fire ChatPanel's fetch / mount every other panel
  const [visitedTabs, setVisitedTabs] = useState<Set<SidebarTab>>(new Set(['toc']))
  useEffect(() => {
    if (tab) setVisitedTabs(prev => new Set(prev).add(tab))
  }, [tab])
  const show = (t: SidebarTab) => visitedTabs.has(t)

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    document.body.classList.add('sidebar-resizing')
    const startX = e.clientX
    const startW = widthRef.current
    const move = (ev: PointerEvent) => {
      const w = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startW + (ev.clientX - startX)))
      setWidth(w)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      document.body.classList.remove('sidebar-resizing')
      localStorage.setItem('zreader.sidebarWidth', String(widthRef.current))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    // a cancelled gesture (common on touch) must not leak the listeners
    // or leave the resizing cursor class on <body> forever
    window.addEventListener('pointercancel', up)
  }

  const activeLabel = TABS.find(t => t.id === tab)?.label ?? ''
  const visibleTabs = TABS.filter(t => (
    (t.id !== 'characters' || showCharactersSidebar)
    && (t.id !== 'assistant' || showAiSidebar)
  ))
  const isMobile = useIsMobile()

  const panel = (
    <aside
      className="sidebar"
      style={isMobile ? undefined : { width }}
      onMouseDown={e => e.stopPropagation()}
    >
      {!isMobile && <div className="sidebar-resizer" onPointerDown={startResize} onDoubleClick={() => setWidth(DEFAULT_WIDTH)} />}
      <header className="sidebar-header">
        <span className="sidebar-title">{activeLabel}</span>
        <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close sidebar"><X size={16} /></button>
      </header>
        <div className="sidebar-body">
          {show('toc') && (
          <div className={`sidebar-tab${tab === 'toc' ? ' active' : ''}`}>
            <TocPanel view={view} currentIndex={currentIndex} />
          </div>
          )}
          {show('search') && (
          <div className={`sidebar-tab${tab === 'search' ? ' active' : ''}`}>
            <SearchPanel view={view} active={tab === 'search'} currentIndex={currentIndex} />
          </div>
          )}
          {show('notes') && (
          <div className={`sidebar-tab${tab === 'notes' ? ' active' : ''}`}>
            <NotebookPanel
              view={view}
              bookId={bookId}
              annotations={annotations}
              notes={notes}
              loading={notebookLoading}
              active={tab === 'notes'}
              currentCfi={currentCfi}
              onBrowse={onBrowse}
              onOpen={onOpenAnnotation}
              onRemove={onRemoveAnnotation}
              onNote={onNoteAnnotation}
              onAddNote={onAddNote}
              onUpdateNote={onUpdateNote}
              onRemoveNote={onRemoveNote}
            />
          </div>
          )}
          {show('bookmarks') && (
          <div className={`sidebar-tab${tab === 'bookmarks' ? ' active' : ''}`}>
            <BookmarksPanel
              bookmarks={bookmarks}
              onOpen={onOpenBookmark}
              onRemove={onRemoveBookmark}
            />
          </div>
          )}
          {show('characters') && (
          <div className={`sidebar-tab characters-tab${tab === 'characters' ? ' active' : ''}`}>
            {characters && assistant && (
              <CharactersPanel
                bookId={assistant.bookId}
                currentSection={characters.currentSection}
                language={characters.language}
                chapterLabel={characters.chapterLabel}
                onVoicesChanged={characters.onVoicesChanged}
                ensureIndex={characters.ensureIndex}
                onAskAbout={characters.onAskAbout}
                onJumpToSection={characters.onJumpToSection}
                onCastChanged={characters.onCastChanged}
                bgState={characters.bgState}
                runBgExtraction={characters.runBgExtraction}
                controlBgExtraction={characters.controlBgExtraction}
              />
            )}
          </div>
          )}
          {show('assistant') && (
          <div className={`sidebar-tab assistant-tab${tab === 'assistant' ? ' active' : ''}`}>
            {assistant && (
              <ChatPanel
                bookId={assistant.bookId}
                bookTitle={assistant.bookTitle}
                initialContext={assistant.initialContext}
                getSelectionContext={assistant.getSelectionContext}
                getReaderContext={assistant.getReaderContext}
                indexBook={assistant.indexBook}
                onSaveNote={assistant.onSaveNote}
                onConsumeInitialContext={assistant.onConsumeInitialContext}
                onOpenSettings={assistant.onOpenSettings}
                onCiteJump={assistant.onCiteJump}
              />
            )}
          </div>
          )}
        </div>
        <nav className="sidebar-tabs">
          {visibleTabs.map(t => (
            <button
              key={t.id}
              className={`sidebar-tab-btn${tab === t.id ? ' active' : ''}`}
              title={t.label}
              aria-label={t.label}
              onClick={() => {
                if (tab === t.id) onClose()
                else onSelectTab(t.id)
              }}
            >
              <span className="sidebar-tab-ico">{(() => { const Ico = t.icon; return <Ico size={15} strokeWidth={1.9} /> })()}</span>
              <span className="sidebar-tab-lbl">{t.label}</span>
            </button>
          ))}
        </nav>
      </aside>
  )

  return isMobile ? (
    <BottomSheet open onClose={onClose}>
      {panel}
    </BottomSheet>
  ) : (
    <div className="sidebar-backdrop" onMouseDown={onClose}>
      {panel}
    </div>
  )
}
