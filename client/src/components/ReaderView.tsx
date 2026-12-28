import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Library, PanelLeft, Search, NotebookPen, Bookmark, Settings as Gear, Zap, AlignLeft, Headphones, ArrowDownToLine, Music, ChevronLeft, ChevronRight, X, SkipForward, Volume2, VolumeX, RefreshCw } from 'lucide-react'
import 'foliate-js/view.js'
import { Overlayer } from 'foliate-js/overlayer.js'
import { AI_INDEX_FORMAT_VERSION, completeBook, getBook, heartbeatReading, resetReadingPace, saveProgress, getBookProgress, getBookIndexStatus, indexBookSections, getBookCharacterExtractionJob, listBookCharacters, startBookCharacterExtractionJob, streamCharacterExtractionJob, controlCharacterExtractionJob, updateBook, type BookCharacter, type CharacterExtractionDiagnostic, type CharacterExtractionJob, type CompletionInfo } from '../api'
import { buildReaderCSS, buildReaderMaterialCSS, flattenBookTypography, isDarkMode, loadBookOverrides, saveBookOverrides, clearBookOverrides, themeByName, usePrefersDark } from '../settings'
import { isFixedLayoutRenderer, fixedLayoutZoomAttribute } from '../lib/readerGeometry'
import type { Annotation, Book, ReaderSettings } from '../types'
import type { FolAnnotation, FolViewElement, TOCItem } from '../lib/foliate'
import { highlightColorHex, type HighlightColor } from '../lib/annotations'
import { findGlobalMatches } from '../lib/globalAnnotations'
import { planAnnotationOverlaySync, type DrawnAnnotation } from '../lib/annotationOverlay'
import { CompletionSheet } from './reader/CompletionSheet'
import { useNotebook } from '../hooks/useNotebook'
import { useFonts } from '../hooks/useFonts'
import { useTTS } from '../hooks/useTTS'
import { useTheatre, THEATRE_PAUSED, type TheatreController } from '../hooks/useTheatre'
import { useOffline } from '../hooks/useOffline'
import { SettingsDrawer } from './SettingsDrawer'
import { ReaderSidebar, type SidebarTab } from './reader/ReaderSidebar'
import { SelectionToolbar } from './reader/SelectionToolbar'
import { KeyboardHelp } from './reader/KeyboardHelp'
import { CharacterPopup } from './reader/CharacterPopup'
import { FootnotePopup } from './reader/FootnotePopup'
import { AutoScrollPill } from './reader/AutoScrollPill'
import { TTSBar } from './reader/TTSBar'
import { LookupPopup } from './reader/LookupPopup'
import { TranslatePopup } from './reader/TranslatePopup'
import { isFootnoteLink } from '../lib/footnotes'
import {
  classifyMediaFit,
  collectSectionImages,
  detectMediaTarget,
  toStableImageSrc,
  type MediaTarget,
  type SectionImage,
} from '../lib/media'
import { sliceGeometry, inTurnZone, turnDirection, type SliceGeo } from '../lib/turnZones'
import { applyProofreadRules } from '../lib/proofread'
import { buildBlocks, loadSectionDoc, type TTSBlock, type TTSSentence } from '../lib/tts'
import { createWheelDetector } from '../lib/wheelGesture'
import { MOOD_ICONS, MOOD_LABELS, extractMoodText, extractSceneText, moodContextHash, moodTintColor, sampleTextForMood, type Mood } from '../lib/mood'
import { aiLookup, lookupWord, reclassifyBookMoods, type AiChatContext, type AiLookupResult, type DictEntry } from '../api'
import { useAiSpoilers } from '../hooks/useAiSpoilers'
import { useProofread } from '../hooks/useProofread'
import { useMood } from '../hooks/useMood'
import { useAmbientMusic } from '../hooks/useAmbientMusic'
import { buildSelectionContext, normalizeContextText, paragraphForSelection } from '../lib/aiContext'
import { parseAiError, type AiErrorInfo } from '../lib/aiErrors'
import { ProofreadPopup } from './reader/ProofreadPopup'
import { ProofreadRulesPanel } from './reader/ProofreadRulesPanel'
import { RsvpStartDialog, RsvpOverlay } from './reader/RsvpOverlay'
import { ImageViewer } from './reader/ImageViewer'
import { TableViewer } from './reader/TableViewer'
import { ParagraphOverlay } from './reader/ParagraphOverlay'
import { QuoteCardDialog } from './reader/QuoteCardDialog'
import { AtmosphereFX } from '../lib/particles'
import { haptic } from '../lib/haptics'
import { useIsMobile } from '../hooks/useIsMobile'
import { assetUrl } from '../lib/base'
import { pushBackHandler } from '../lib/backStack'
import { MobileReaderBar, type ReaderPanelId } from './reader/MobileReaderBar'
import { ReaderPanels } from './reader/ReaderPanels'
import { DEFAULT_MINUTES_PER_PAGE, formatReadingTime, getReadingProgress, getReadingTimeEstimate } from '../lib/readingProgress'
import { scrollRendererBy } from '../lib/autoScroll'
import { extractSectionText } from '../lib/aiSummary'

interface Props {
  book: Book
  settings: ReaderSettings
  onSettingsChange: (partial: Partial<ReaderSettings>) => void
  onExit: () => void
  /** open another book from inside the reader (the finish line's "start the
   *  next volume") — optional so plain mounts stay valid */
  onOpenBook?: (book: Book) => void
}

const safeReaderFraction = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0

interface Markup {
  x: number
  y: number
  index: number
  range: Range
}

/** viewport-space centres of the two resize grips on the open annotation */
interface HandlePair {
  start: { x: number; y: number }
  end: { x: number; y: number }
}

/** one grip drag in progress; the end the user did NOT grab stays fixed */
interface HandleDrag {
  annotation: Annotation
  side: 'start' | 'end'
  doc: Document
  index: number
  frame: HTMLElement
  /** the reader viewport that clips the section (the foliate-view element) */
  host: HTMLElement
  fixedNode: Node
  fixedOffset: number
  /** last pointer position (client coords) — repeat page turns re-test it */
  pointer: { x: number; y: number }
  /** where the drag grabbed the grip: edge turns need a deliberate move, so
      grabbing a grip that already sits in the flip band cannot flip a page
      on a pause alone */
  origin: { x: number; y: number }
  /** after an edge page turn the endpoint stays where the turn parked it
      until the pointer moves again */
  holdAt: { x: number; y: number } | null
}

/** how the visible slice of a section sits inside the reader viewport */
const sliceGeo = (frame: HTMLElement, host: HTMLElement): SliceGeo | null =>
  sliceGeometry(frame.getBoundingClientRect(), host.getBoundingClientRect())

/** the caret at the first word of the visible slice — where a page turn
    parks the dragged endpoint */
const sliceStartCaret = (g: SliceGeo, doc: Document): { node: Node; offset: number } | null =>
  caretInDoc(doc, g.visLeft - g.frame.left + 4, g.visTop - g.frame.top + 4)

/** client-space point of a caret — pins the grip after an edge page turn */
const caretPoint = (doc: Document, frame: HTMLElement, node: Node, offset: number): { x: number; y: number } | null => {
  try {
    const range = doc.createRange()
    const len = node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length
    const start = Math.min(Math.max(offset, 0), Math.max(len - 1, 0))
    range.setStart(node, start)
    range.setEnd(node, Math.min(start + 1, len))
    const rect = range.getBoundingClientRect()
    if (!rect || (rect.width < 1 && rect.height < 1)) return null
    const fr = frame.getBoundingClientRect()
    return { x: fr.left + rect.left, y: fr.top + rect.bottom }
  } catch {
    return null
  }
}

/** does the tap point land on an annotation foliate has drawn? Its own
    overlayer hit-test is the same test that opens the editor popup. */
const tapHitsAnnotation = (view: FolViewElement, index: number, e: MouseEvent): boolean => {
  try {
    const overlayer = view.renderer?.getContents().find(c => c.index === index)?.overlayer as
      | { hitTest?: (point: { x: number; y: number }) => unknown[] }
      | undefined
    return !!overlayer?.hitTest?.({ x: e.clientX, y: e.clientY })?.length
  } catch {
    return false
  }
}

/** hold time before the first edge turn, then the cadence while held */
const TURN_DWELL_MS = 280
const TURN_REPEAT_MS = 550
/** How long a tap-zone action waits out the double-click window (see
 *  runTap in onPageLoad) before running. */
const TAP_DOUBLE_CLICK_GRACE_MS = 250
/** pointer travel that releases a parked endpoint after a page turn */
const TURN_HOLD_SLOP = 12

/* Point -> caret inside a section document. EPUB sections are XML documents,
   where both spellings exist across engines; a point outside the text still
   resolves to the nearest caret, which is what a text handle wants. */
const caretInDoc = (doc: Document, x: number, y: number): { node: Node; offset: number } | null => {
  const d = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node | null; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  try {
    if (typeof d.caretPositionFromPoint === 'function') {
      const cp = d.caretPositionFromPoint(x, y)
      if (cp?.offsetNode) return { node: cp.offsetNode, offset: cp.offset }
    }
    if (typeof d.caretRangeFromPoint === 'function') {
      const r = d.caretRangeFromPoint(x, y)
      if (r) return { node: r.startContainer, offset: r.startOffset }
    }
  } catch { /* point outside the section box */ }
  return null
}

const toFolAnnotation = (a: Annotation): FolAnnotation => ({
  type: a.kind,
  value: a.cfi,
  color: a.kind === 'highlight' ? highlightColorHex(a.color) : '#9a9892',
  note: a.note ?? undefined,
  ...(a.style === 'squiggly' ? { style: 'squiggly' as const } : {}),
})

// appearance keys stored per book; everything else stays global.
// NOTE: 'theme' is intentionally NOT here — it's app-wide (chrome +
// page); only the book page's typography/layout is per-book
const BOOK_SETTING_KEYS: (keyof ReaderSettings)[] = [
  'fontFamily', 'fontSize', 'lineHeight', 'zoom', 'pageWidth', 'gap', 'flow',
  'texture', 'textureOpacity',
  'wordSpacing', 'letterSpacing', 'textIndent', 'paragraphMargin',
  'fullJustification', 'hyphenation',
  'pageMarginTop', 'pageMarginBottom', 'pageMarginLeft', 'pageMarginRight',
  'maxColumnCount', 'maxBlockSize',
]

type MediaViewerState =
  | { kind: 'image'; images: SectionImage[]; index: number }
  | { kind: 'table'; html: string }

/* Background cast extraction is best-effort and must never disturb reading, so
   a failure — quota exhausted, or a model the provider refuses to serve — backs
   off for the rest of the browser session. The back-off has to survive
   ReaderView remounts: held only in a ref it was reset the moment the book was
   reopened, so every single open re-fired an extraction job that could never
   succeed. Scoped per book so a different book still gets its cast. The manual
   "Extract" action in the Characters panel is deliberately untouched, so fixing
   the key or model recovers immediately without waiting for the session to end. */
const CAST_PAUSE_KEY = 'zr:ai-casts-paused'

const pausedCastBooks = (): Set<string> => {
  try {
    const raw = sessionStorage.getItem(CAST_PAUSE_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

const setCastPaused = (bookId: string, paused: boolean) => {
  try {
    const next = pausedCastBooks()
    if (paused) next.add(bookId)
    else next.delete(bookId)
    sessionStorage.setItem(CAST_PAUSE_KEY, JSON.stringify([...next]))
  } catch {
    /* private mode / quota — the in-memory ref still guards this mount */
  }
}

/* Only provider-side refusals (quota, a model the provider will not serve, an
   unparseable response) are worth remembering for the whole session. A network
   blip is transient, so it keeps the in-memory pause for this mount only and
   gets another chance on the next book open. */
const autoPausePersists = (code: string | undefined): boolean =>
  !!code && code !== 'network'

export function ReaderView({ book, settings: baseSettings, onSettingsChange: baseChange, onExit, onOpenBook }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<FolViewElement | null>(null)
  const lastCfi = useRef<string | null>(book.progress_cfi)
  const saveTimer = useRef<number | null>(null)
  const percentRef = useRef(safeReaderFraction(book.progress_fraction))
  // the heartbeat needs the page count too: the server sizes its "this was a
  // jump, not reading" guard from pages-per-minute, which needs the book's
  // length — a ref because the heartbeat effect only depends on book.id
  const pageTotalRef = useRef<number | null>(book.page_count ?? null)
  const [percent, setPercent] = useState(safeReaderFraction(book.progress_fraction))
  /* seconds to read this book at the reader's own pace, from the server's
     reading_log — null means "not enough history", and the flat default is
     used instead of inventing a number */
  const [paceSeconds, setPaceSeconds] = useState<number | null>(null)
  /* the finish line: the completion moment, shown once per book the first
     time the reader reaches the end — never again on a re-read */
  const [completion, setCompletion] = useState<CompletionInfo | null>(null)
  const completionAskedRef = useRef(false)
  /* foliate's own "this is the last page of the last section" — fractions
     stay ~10% short on the last page of a 2-up layout, so the relocate
     fraction alone can never see the finish */
  const [rendererAtEnd, setRendererAtEnd] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [fixedLayout, setFixedLayout] = useState(false)
  const fixedLayoutRef = useRef(false)
  /* the reader's spoiler policy for this book — shared with the chat and the
     cast panel, so the lookup knows how much of the book it may read */
  const [allowSpoilers] = useAiSpoilers(book.id)
  const allowSpoilersRef = useRef(allowSpoilers)
  useEffect(() => { allowSpoilersRef.current = allowSpoilers }, [allowSpoilers])

  // per-book settings: overrides layered over the global defaults, loaded
  // when the book opens, saved (debounced) when appearance settings change
  const [bookOverrides, setBookOverrides] = useState<Partial<ReaderSettings> | null>(null)
  const bookSaveTimer = useRef<number | null>(null)
  const pendingBookSaveRef = useRef<{ bookId: string; patch: Partial<ReaderSettings> } | null>(null)

  useEffect(() => {
    // per-device appearance overrides — read from localStorage (never the
    // server: fonts/layout differ per device, only progress syncs)
    setBookOverrides(loadBookOverrides(book.id))
  }, [book.id])

  const settings = useMemo<ReaderSettings>(
    () => bookOverrides ? { ...baseSettings, ...bookOverrides } : baseSettings,
    [baseSettings, bookOverrides],
  )

  const onSettingsChange = useCallback((partial: Partial<ReaderSettings>) => {
    const appearance: Partial<ReaderSettings> = {}
    const rest: Partial<ReaderSettings> = {}
    for (const [key, value] of Object.entries(partial)) {
      if (BOOK_SETTING_KEYS.includes(key as keyof ReaderSettings)) {
        ;(appearance as Record<string, unknown>)[key] = value
      } else {
        ;(rest as Record<string, unknown>)[key] = value
      }
    }
    if (Object.keys(appearance).length) {
      setBookOverrides(prev => {
        const next = { ...(prev ?? {}), ...appearance }
        if (bookSaveTimer.current !== null) window.clearTimeout(bookSaveTimer.current)
        pendingBookSaveRef.current = { bookId: book.id, patch: next }
        bookSaveTimer.current = window.setTimeout(() => {
          pendingBookSaveRef.current = null
          saveBookOverrides(book.id, next)
        }, 800)
        return next
      })
    }
    if (Object.keys(rest).length) baseChange(rest)
  }, [book.id, baseChange])

  const resetBookSettings = useCallback(() => {
    if (bookSaveTimer.current !== null) window.clearTimeout(bookSaveTimer.current)
    clearBookOverrides(book.id)
    setBookOverrides(null)
  }, [book.id])
  const [sidebarTab, setSidebarTab] = useState<SidebarTab | null>(null)
  const sidebarRef = useRef<SidebarTab | null>(null)
  const settingsOpenRef = useRef(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef(false)
  // chrome starts visible everywhere (Android users found the hidden-start
  // chrome "gone"); focus mode hides it while reading, taps still toggle it
  const [menuHidden, setMenuHidden] = useState(false)
  const offlineSync = useOffline()
  const isMobile = useIsMobile()
  const [readerPanel, setReaderPanel] = useState<ReaderPanelId | null>(null)
  const readerPanelRef = useRef(readerPanel)
  useEffect(() => { readerPanelRef.current = readerPanel }, [readerPanel])
  const restyleTimerRef = useRef<number | null>(null)
  const menuHiddenRef = useRef(false)
  const moodMenuOpenRef = useRef(false)
  const characterPopRef = useRef(false)

  // command palette events (Ctrl+K)
  useEffect(() => {
    const onPalette = (e: Event) => {
      const tab = (e as CustomEvent).detail as SidebarTab | undefined
      setReaderPanel(null)
      closeFloatingMenus()
      if (tab) {
        setSettingsOpen(false)
        setSidebarTab(tab)
      } else {
        setSidebarTab(null)
        setSettingsOpen(true)
      }
    }
    document.addEventListener('zr:sidebar', onPalette)
    document.addEventListener('zr:settings', onPalette)
    return () => {
      document.removeEventListener('zr:sidebar', onPalette)
      document.removeEventListener('zr:settings', onPalette)
    }
  }, [])
  const [chapterLabel, setChapterLabel] = useState('')
  const [currentSection, setCurrentSection] = useState<number | null>(null)
  const [scrub, setScrub] = useState<number | null>(null)
  const [locationCfi, setLocationCfi] = useState<string | null>(book.progress_cfi ?? null)
  const [locTotal, setLocTotal] = useState<number | null>(null)
  const visibleRangeRef = useRef<Range | null>(null)
  const prefersDark = usePrefersDark()
  const isDark = isDarkMode(settings.themeMode, prefersDark)
  const prefersDarkRef = useRef(prefersDark)
  useEffect(() => { prefersDarkRef.current = prefersDark }, [prefersDark])
  const notebook = useNotebook(book.id)
  const notebookRef = useRef(notebook)
  const fonts = useFonts()
  const fontsRef = useRef(fonts.fonts)
  const drawnRef = useRef<Map<number, Map<string, DrawnAnnotation>>>(new Map())
  const globalDrawnRef = useRef<Map<number, Set<string>>>(new Map())
  const annotationSyncRef = useRef<Map<number, Promise<void>>>(new Map())
  const readyRef = useRef(false)
  const [viewReady, setViewReady] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  const chapterLabelRef = useRef('')
  const sectionIndexRef = useRef<number | null>(null)
  const sectionFractionRef = useRef<number | null>(null)
  const [markup, setMarkup] = useState<Markup | null>(null)
  const [quoteText, setQuoteText] = useState<string | null>(null)
  const quoteTextRef = useRef<string | null>(null)
  useEffect(() => { quoteTextRef.current = quoteText }, [quoteText])
  const markupRef = useRef<Markup | null>(null)
  const [notePop, setNotePop] = useState<{ x: number; y: number; aboveY?: number; annotation: Annotation; startEditing?: boolean } | null>(null)
  const notePopRef = useRef(false)
  // resize grips on the annotation whose editor is open; `dragPoint` follows
  // the pointer for the grabbed grip (the other stays on the opposite corner)
  const [handlePair, setHandlePair] = useState<HandlePair | null>(null)
  const [draggingHandle, setDraggingHandle] = useState<'start' | 'end' | null>(null)
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null)
  const handleDragRef = useRef<HandleDrag | null>(null)
  const turnRef = useRef<{ dir: 1 | -1; timer: number | null } | null>(null)
  // "paging through annotations" mode (floating prev/next bar over the page)
  const [browse, setBrowse] = useState<{ cfis: string[]; index: number } | null>(null)
  const browseRef = useRef(browse)
  useEffect(() => { browseRef.current = browse }, [browse])
  // the annotation cfi whose popup the user most recently asked for by
  // navigating (sidebar row click). null = no expectation (any event is a
  // real tap); '' = navigation with NO popup wanted (browse/bookmark). A
  // stale show-annotation event from a superseded navigation must not fire.
  const navCfiRef = useRef<string | null>(null)
  const tapZonesRef = useRef(settings.tapZones)
  const settingsRef = useRef(settings)
  const [footnote, setFootnote] = useState<{ a: HTMLAnchorElement; href: string } | null>(null)
  const footnoteOpenRef = useRef(false)
  const [initialAiContext, setInitialAiContext] = useState<AiChatContext | null>(null)
  const consumeInitialAiContext = useCallback(() => setInitialAiContext(null), [])
  const [proofPop, setProofPop] = useState<{ x: number; y: number; text: string } | null>(null)
  // the book's AI-tracked cast — checked on every lookup tap so character
  // names resolve to a "who is this?" card instead of a dictionary entry
  const [characterPop, setCharacterPop] = useState<{ x: number; y: number; character: BookCharacter } | null>(null)
  const castRef = useRef<BookCharacter[]>([])
  const refreshCast = useCallback(() => {
    void listBookCharacters(book.id, currentSection ?? 0)
      .then(r => { castRef.current = r.characters })
      .catch(() => { castRef.current = [] })
  }, [book.id, currentSection])
  useEffect(() => { refreshCast() }, [refreshCast])

  // Cast extraction follows forward reading only. Going back is common while
  // checking a name, and must never start a second request or make the cast
  // look as though it was rebuilt; the server keeps the complete cast while
  // the Characters panel applies the spoiler-position filter.
  const castExtractRef = useRef({ highestRequestedSection: -1, bookId: '' })
  const bgCharAutoPausedRef = useRef(false)
  const bgCharacterRunnerRef = useRef<(allowSpoilers: boolean, currentSection: number) => Promise<void>>(async () => {})
  useEffect(() => {
    if (!settings.aiCharacters || currentSection == null) return
    if (castExtractRef.current.bookId !== book.id) {
      // rehydrate this book's back-off so reopening it does not retry a
      // provider that already refused
      bgCharAutoPausedRef.current = pausedCastBooks().has(book.id)
      castExtractRef.current = { highestRequestedSection: -1, bookId: book.id }
    }
    if (bgCharAutoPausedRef.current) return
    if (currentSection <= castExtractRef.current.highestRequestedSection) return
    const sectionToExtract = currentSection
    const timer = window.setTimeout(() => {
      // A later effect may have scheduled a newer forward section while this
      // timer was waiting; only the highest section should start extraction.
      if (sectionToExtract <= castExtractRef.current.highestRequestedSection) return
      castExtractRef.current.highestRequestedSection = sectionToExtract
      void bgCharacterRunnerRef.current(false, sectionToExtract)
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [currentSection, settings.aiCharacters, book.id])
  const proofPopRef = useRef(false)
  const [proofSaving, setProofSaving] = useState(false)
  const [proofRulesOpen, setProofRulesOpen] = useState(false)
  const proofRulesOpenRef = useRef(false)
  const proofread = useProofread(book.id)
  const proofreadRulesRef = useRef(proofread.rules)
  const currentDocRef = useRef<Document | null>(null)
  const appliedRulesKeyRef = useRef('')
  const [rsvpStartOpen, setRsvpStartOpen] = useState(false)
  const [rsvpMode, setRsvpMode] = useState<{ speakOn: boolean } | null>(null)
  const rsvpModeRef = useRef(rsvpMode)
  useEffect(() => { rsvpModeRef.current = rsvpMode }, [rsvpMode])
  const [rsvpView, setRsvpView] = useState<{
    word: string | null
    sentence: string | null
    pos: { sentence: number; total: number } | null
    label: string
  }>({ word: null, sentence: null, pos: null, label: '' })
  const [rsvpPaused, setRsvpPaused] = useState(false)
  const rsvpPausedRef = useRef(false)
  const rsvpWordsRef = useRef<{ text: string; sentence: string }[]>([])
  const rsvpIdxRef = useRef(0)
  const rsvpSectionRef = useRef(0)
  const rsvpTimerRef = useRef<number | null>(null)
  useEffect(() => {
    // leaving the reader must stop the silent-RSVP interval, or it keeps
    // firing forever on the phone (setState on an unmounted component)
    return () => {
      if (rsvpTimerRef.current !== null) {
        window.clearInterval(rsvpTimerRef.current)
        rsvpTimerRef.current = null
      }
      rsvpModeRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [paraMode, setParaMode] = useState<{
    blocks: TTSBlock[]
    section: number
    idx: number
    label: string
  } | null>(null)
  const paraRef = useRef<{ blocks: TTSBlock[]; section: number; idx: number } | null>(null)
  const paraModeRef = useRef<typeof paraMode>(null)
  const [sectionMood, setSectionMood] = useState<{ mood: Mood; intensity: number; source: 'ai' | 'local' } | null>(null)
  const [sceneMood, setSceneMood] = useState<{ mood: Mood; intensity: number; source: 'ai' | 'local' } | null>(null)
  const moodSectionRef = useRef('')
  const moodRequestRef = useRef(0)
  const sceneContextRef = useRef('')
  const sceneRequestRef = useRef(0)
  const sceneTimerRef = useRef<number | null>(null)
  const moodRef = useRef<Mood | null>(null)
  const moods = useMood(book.id)
  const moodGetterRef = useRef(moods.getMood)
  const sceneMoodGetterRef = useRef(moods.getSceneMood)
  useEffect(() => {
    moodGetterRef.current = moods.getMood
    sceneMoodGetterRef.current = moods.getSceneMood
  }, [moods.getMood, moods.getSceneMood])

  // Atmosphere state belongs to the open book and its active section. Clear
  // it before a book switch can load a new document, so the previous book's
  // mood/music/visuals can never briefly leak into the new one.
  useEffect(() => {
    moodSectionRef.current = ''
    moodRequestRef.current += 1
    sceneRequestRef.current += 1
    if (sceneTimerRef.current !== null) {
      window.clearTimeout(sceneTimerRef.current)
      sceneTimerRef.current = null
    }
    sceneContextRef.current = ''
    sectionIndexRef.current = null
    sectionFractionRef.current = null
    chapterLabelRef.current = ''
    moodRef.current = null
    setCurrentSection(null)
    setChapterLabel('')
    setSectionMood(null)
    setSceneMood(null)
    setInitialAiContext(null)
  }, [book.id])

  const atmosphereMood = sceneMood ?? sectionMood

  // atmosphere visual effects live INSIDE each section document (fixed
  // canvas, z-index -1): particles render between the page background and
  // the text — always visible, never covering the letters
  const fxDocsRef = useRef<Map<Document, { canvas: HTMLCanvasElement; fx: AtmosphereFX }>>(new Map())
  const attachFxToDoc = (doc: Document, mood: Mood) => {
    if (fxDocsRef.current.has(doc) || !doc.body) return
    const canvas = doc.createElement('canvas')
    canvas.style.cssText =
      'position: fixed; inset: 0; width: 100%; height: 100%; z-index: -1; pointer-events: none;'
    doc.body.append(canvas)
    const fx = new AtmosphereFX(canvas, mood, fxStrength())
    fx.start()
    fxDocsRef.current.set(doc, { canvas, fx })
  }
  // combined visual strength: user setting × mood intensity × TTS dimming
  // (the voice already carries the scene — the field steps back so it
  // doesn't compete with the narration)
  const fxStrength = () => {
    const strength = Math.max(0.2, Math.min(1, settingsRef.current.atmosphereVisualStrength))
    const intensity = Math.max(0.2, Math.min(1, atmosphereMood?.intensity ?? 0.5))
    const ttsDim = ttsActiveRef.current ? 0.5 : 1
    return Math.max(0.1, Math.min(1, strength * intensity * ttsDim))
  }
  const ttsActiveRef = useRef(false)
  const detachAllFx = () => {
    for (const { canvas, fx } of fxDocsRef.current.values()) {
      fx.destroy()
      canvas.remove()
    }
    fxDocsRef.current.clear()
  }
  useEffect(() => {
    moodRef.current = atmosphereMood?.mood ?? null
    const enabled = settings.atmosphereOn && settings.atmosphereVisual
    detachAllFx()
    if (!enabled || !atmosphereMood || atmosphereMood.mood === 'neutral') return
    const activeIndex = sectionIndexRef.current
    if (activeIndex == null) return
    const docs = (viewRef.current?.renderer?.getContents?.() ?? [])
      .filter(c => c.index === activeIndex)
      .map(c => c.doc)
      .filter((d): d is Document => !!d)
    for (const doc of docs) attachFxToDoc(doc, atmosphereMood.mood)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atmosphereMood, settings.atmosphereOn, settings.atmosphereVisual])
  useEffect(() => () => detachAllFx(), [book.id])

  // mood theme tint: softly shift the page colour of the active section while
  // leaving the reader's texture background-image intact.
  useEffect(() => {
    const activeIndex = sectionIndexRef.current
    const theme = themeByName(settings.theme, settings.customThemes)
    const baseBg = (isDark ? theme.dark : theme.light).bg
    const on = settings.atmosphereOn && settings.atmosphereTint
      && atmosphereMood && atmosphereMood.mood !== 'neutral' && activeIndex != null
    const tinted = on
      ? moodTintColor(baseBg, atmosphereMood.mood,
        Math.min(0.5, 0.18 + atmosphereMood.intensity * 0.32))
      : null
    for (const c of (viewRef.current?.renderer?.getContents?.() ?? [])) {
      const doc = c.doc
      if (!doc?.documentElement) continue
      if (tinted && c.index === activeIndex) {
        doc.documentElement.style.backgroundColor = tinted
        if (doc.body) doc.body.style.backgroundColor = tinted
      } else {
        doc.documentElement.style.removeProperty('background-color')
        if (doc.body) doc.body.style.removeProperty('background-color')
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atmosphereMood, settings.atmosphereOn, settings.atmosphereTint,
    settings.theme, settings.customThemes, isDark, book.id])
  const [dictPop, setDictPop] = useState<{
    x: number; y: number; word: string; lang: string
    mode: 'dictionary' | 'ai'
    entries: DictEntry[]
    aiResult: AiLookupResult | null
    aiError: string | null
    /** the structured failure — kind, retryability, the provider's own words */
    aiErrorInfo: AiErrorInfo | null
    /** the exact request this popup was opened with — Retry replays it */
    aiReq: { text: string; paragraph: string; word: string; lang: string; x: number; y: number } | null
    loading: boolean; error: string | null; needsConfig: boolean
  } | null>(null)
  // guards the same-word re-tap race: the slower of two identical lookups
  // must not overwrite the newer answer
  const lookupSeqRef = useRef(0)
  const [transPop, setTransPop] = useState<{ x: number; y: number; text: string; from: string; bookId: string } | null>(null)
  const aidsOpenRef = useRef(false)
  const [autoOn, setAutoOn] = useState(false)
  const autoOnRef = useRef(false)
  const [autoPaused, setAutoPaused] = useState(false)
  const autoNavigationRef = useRef(false)
  const autoFlowRef = useRef<ReaderSettings['flow'] | null>(null)
  const speedRef = useRef(settings.autoScrollSpeed)
  const [standby, setStandby] = useState(false)
  const standbyRef = useRef(false)
  const standbyFiredRef = useRef(false)
  const standbyTimerRef = useRef<number | null>(null)
  // last reader activity (tap/key/page turn/scroll) — the stats heartbeat
  // stops counting after a few idle minutes so an open reader doesn't
  // quietly accrue reading time nobody is reading
  const lastActivityRef = useRef(Date.now())
  const bumpActivity = () => { lastActivityRef.current = Date.now() }
  const tapActionsRef = useRef({
    prev: () => {},
    next: () => {},
    toc: () => {},
    settings: () => {},
    menu: () => {},
  })
  // Readest wheel-to-page-flip: one detector per reader (state persists
  // across section loads — a gesture straddling a section change must not
  // double-flip)
  const wheelDetectorRef = useRef<ReturnType<typeof createWheelDetector> | null>(null)
  if (!wheelDetectorRef.current) wheelDetectorRef.current = createWheelDetector()

  useEffect(() => { sidebarRef.current = sidebarTab }, [sidebarTab])
  useEffect(() => { settingsOpenRef.current = settingsOpen }, [settingsOpen])
  useEffect(() => { helpRef.current = helpOpen }, [helpOpen])
  useEffect(() => { notebookRef.current = notebook }, [notebook])
  useEffect(() => { fontsRef.current = fonts.fonts }, [fonts.fonts])
  useEffect(() => { notePopRef.current = !!notePop }, [notePop])
  useEffect(() => { markupRef.current = markup }, [markup])
  useEffect(() => { tapZonesRef.current = settings.tapZones }, [settings.tapZones])
  useEffect(() => { menuHiddenRef.current = menuHidden }, [menuHidden])

  // fullscreen image/table viewers (Readest parity) — opened by tapping
  // media in the book. mediaUrlsRef holds the viewer's own object URLs
  // (re-minted from foliate's blob: URLs, which die when the section
  // unloads mid-view) and is revoked whenever the viewer closes.
  const [mediaViewer, setMediaViewer] = useState<MediaViewerState | null>(null)
  const mediaViewerRef = useRef(false)
  const mediaUrlsRef = useRef<string[]>([])
  const mediaTokenRef = useRef(0)
  // the element the current click landed on — foliate's link event fires
  // before our click handler runs, so onLink reads this capture-time stash
  const clickTargetRef = useRef<EventTarget | null>(null)
  useEffect(() => { mediaViewerRef.current = mediaViewer !== null }, [mediaViewer])
  useEffect(() => () => {
    for (const url of mediaUrlsRef.current) URL.revokeObjectURL(url)
    mediaUrlsRef.current = []
  }, [])

  const closeMedia = useCallback(() => {
    mediaTokenRef.current++
    for (const url of mediaUrlsRef.current) URL.revokeObjectURL(url)
    mediaUrlsRef.current = []
    setMediaViewer(null)
  }, [])

  const openMedia = useCallback(async (media: MediaTarget, doc: Document, index: number) => {
    const token = ++mediaTokenRef.current
    if (media.kind === 'table') {
      setMediaViewer({ kind: 'table', html: media.html })
      return
    }
    const view = viewRef.current
    const images = collectSectionImages(doc, index, (i, range) => {
      try { return view ? view.getCFI(i, range) : null } catch { return null }
    })
    // the pressed image always belongs to its own list so prev/next starts
    // where the user tapped
    let start = images.findIndex(im => im.src === media.src)
    if (start < 0) {
      images.unshift({ src: media.src, alt: media.alt, cfi: null })
      start = 0
    }
    const originals = images.map(im => im.src)
    const stable = await Promise.all(originals.map(toStableImageSrc))
    const owned: string[] = []
    stable.forEach((s, i) => { if (s !== originals[i]) owned.push(s) })
    if (token !== mediaTokenRef.current) {
      owned.forEach(u => URL.revokeObjectURL(u))
      return
    }
    mediaUrlsRef.current.push(...owned)
    setMediaViewer({
      kind: 'image',
      images: images.map((im, i) => ({ ...im, src: stable[i] })),
      index: start,
    })
  }, [])

  const showImage = (next: number) => {
    const mv = mediaViewer
    if (mv?.kind !== 'image') return
    const img = mv.images[next]
    if (!img) return
    setMediaViewer({ ...mv, index: next })
    // land the book on that image so closing the viewer sits at it
    if (img.cfi) {
      const view = viewRef.current
      if (view) {
        navCfiRef.current = ''
        navWithRetry(view, img.cfi)
      }
    }
  }

  // the TTS bar is portaled to body — tell it how high above the screen
  // bottom it must float. It docks just above the bottom chrome (seek
  // band on desktop / mobile tab bar) while that is visible; the chrome
  // is a fixed overlay, so the bar drops to the exact screen bottom when
  // it hides (like the tab bar itself, which sits at bottom: 0). The
  // footer/band height is measured so the bar always clears it exactly
  // instead of using a guess.
  useEffect(() => {
    const header = document.querySelector('.reader-header')
    const footer = document.querySelector(isMobile ? '.reader-footer' : '.bottom-band')
    const apply = () => {
      const headerHeight = header?.getBoundingClientRect().height ?? 0
      const footerHeight = footer?.getBoundingClientRect().height ?? 0
      const bottom = menuHidden
        ? (isMobile ? 0 : 12)
        : footerHeight + 8
      document.documentElement.style.setProperty('--tts-bar-bottom', `${Math.round(bottom)}px`)
      document.documentElement.style.setProperty('--reader-overlay-top', `${menuHidden ? 0 : Math.round(headerHeight)}px`)
      document.documentElement.style.setProperty('--reader-overlay-bottom', `${isMobile && !menuHidden ? Math.round(footerHeight) : 0}px`)
    }
    apply()
    const ro = new ResizeObserver(apply)
    if (header) ro.observe(header)
    if (footer) ro.observe(footer)
    return () => {
      ro.disconnect()
      document.documentElement.style.removeProperty('--tts-bar-bottom')
      document.documentElement.style.removeProperty('--reader-overlay-top')
      document.documentElement.style.removeProperty('--reader-overlay-bottom')
    }
  }, [menuHidden, isMobile, settings.showStickyProgressBar])
  useEffect(() => { settingsRef.current = settings }, [settings])
  useEffect(() => { autoOnRef.current = autoOn }, [autoOn])
  useEffect(() => { speedRef.current = settings.autoScrollSpeed }, [settings.autoScrollSpeed])
  useEffect(() => { footnoteOpenRef.current = !!footnote }, [footnote])
  useEffect(() => { aidsOpenRef.current = !!dictPop || !!transPop }, [dictPop, transPop])
  useEffect(() => { standbyRef.current = standby }, [standby])
  useEffect(() => { proofPopRef.current = !!proofPop }, [proofPop])
  useEffect(() => { proofRulesOpenRef.current = proofRulesOpen }, [proofRulesOpen])
  useEffect(() => { proofreadRulesRef.current = proofread.rules }, [proofread.rules])
  useEffect(() => { rsvpModeRef.current = rsvpMode }, [rsvpMode])
  useEffect(() => { rsvpPausedRef.current = rsvpPaused }, [rsvpPaused])
  useEffect(() => { paraModeRef.current = paraMode }, [paraMode])

  // apply proofread rules when they change: reload the current section so
  // foliate re-creates the document and the rules run on fresh content
  useEffect(() => {
    const key = JSON.stringify(proofread.rules)
    if (key === appliedRulesKeyRef.current) return
    appliedRulesKeyRef.current = key
    if (!readyRef.current) return
    const cfi = lastCfi.current
    if (cfi) void viewRef.current?.goTo(cfi)
  }, [proofread.rules])

  useEffect(() => {
    tapActionsRef.current = {
      prev: () => go('left'),
      next: () => go('right'),
      toc: () => setSidebarTab('toc'),
      settings: () => setSettingsOpen(true),
      menu: () => setMenuHidden(v => !v),
    }
  })

  useEffect(() => { percentRef.current = percent }, [percent])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    lastCfi.current = book.progress_cfi ?? null
    percentRef.current = safeReaderFraction(book.progress_fraction)
    setLocationCfi(book.progress_cfi ?? null)
    setPercent(safeReaderFraction(book.progress_fraction))
    setLocTotal(null)
    setPaceSeconds(null)
    setRendererAtEnd(false)
    setCompletion(null)
    completionAskedRef.current = false
    const view = document.createElement('foliate-view') as FolViewElement
    viewRef.current = view
    setOpenError(null)
    let cleanupPageListeners: (() => void) | null = null
    let selectionGeneration = 0
    let markTimer: number | null = null
    let touchTimer: number | null = null
    let touchDown = false
    // touch gestures that start as a long press are text selection, not a
    // swipe: foliate must not pan the column strip under them
    let touchStartAt = 0
    let longPressMove = false
    const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches
    const scheduleSave = () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        const cfi = lastCfi.current
        if (cfi) void saveProgress(book.id, cfi, percentRef.current)
      }, 500)
    }

    const onRelocate = (e: Event) => {
      const detail = (e as CustomEvent).detail
      lastCfi.current = detail?.cfi ?? null
      // relocate fires per scroll frame in scrolled flow — only set React
      // state when the value actually changed (same-value sets still
      // re-render; this was a full-tree render per scroll frame)
      const cfi = detail?.cfi ?? null
      setLocationCfi(prev => (prev === cfi ? prev : cfi))
      visibleRangeRef.current = detail?.range ?? null
      const rawTotal = detail?.location?.total
      const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : null
      setLocTotal(prev => (prev === total ? prev : total))
      // the finish-line signal: foliate knows "no next section and this is
      // the last page of it" — re-read on every relocate (a plain boolean)
      const atEndNow = view.renderer?.atEnd === true
      setRendererAtEnd(prev => (prev === atEndNow ? prev : atEndNow))
      if (detail?.index != null) scheduleSceneMood(detail.index, detail.range ?? null)
      // page turns and scrolls count as reading activity (a scroll wheel or
      // touch drag fires no key/pointer event)
      bumpActivity()
      if (!standbyRef.current) resetStandby()
    }

    const onRendererRelocate = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        { index: number; fraction: number; tocItem?: { label?: string } }
      if (!Number.isSafeInteger(detail?.index) || detail.index < 0) return
      const sectionChanged = sectionIndexRef.current !== detail.index
      sectionIndexRef.current = detail.index
      const fraction = Number.isFinite(detail.fraction)
        ? Math.max(0, Math.min(1, detail.fraction))
        : (sectionChanged ? 0 : sectionFractionRef.current ?? 0)
      sectionFractionRef.current = fraction
      setCurrentSection(detail.index)
      chapterLabelRef.current = detail.tocItem?.label ?? chapterLabelRef.current
      if (detail.tocItem?.label) setChapterLabel(detail.tocItem.label)
      if (sectionChanged) {
        // Invalidate any classification still in flight for the previous
        // section before asking the active section for its own mood.
        moodSectionRef.current = ''
        moodRequestRef.current += 1
        sceneContextRef.current = ''
        sceneRequestRef.current += 1
        if (sceneTimerRef.current !== null) {
          window.clearTimeout(sceneTimerRef.current)
          sceneTimerRef.current = null
        }
        setSectionMood(null)
        setSceneMood(null)
        // floating popups (footnote/lookup/translate/character/selection) are
        // anchored to page coordinates — a section turn orphans them over the
        // wrong page, so dismiss rather than show stale content
        setFootnote(null)
        setDictPop(null)
        setTransPop(null)
        setCharacterPop(null)
        setMarkup(null)
        setNotePop(null)
      }
      const activeDoc = view.renderer?.getContents?.().find(c => c.index === detail.index)?.doc
      if (activeDoc) {
        maybeFetchMood(detail.index, activeDoc)
        scheduleSceneMood(detail.index)
      }
      const fracs = view.getSectionFractions()
      const start = fracs[detail.index]
      const end = fracs[detail.index + 1]
      const overall = start != null && end != null
        ? start + (end - start) * fraction
        : fraction
      if (Number.isFinite(overall)) {
        // keep the ref exact for the stats heartbeat and progress saves —
        // the state effect only lands after the next render
        percentRef.current = Math.max(0, Math.min(1, overall))
        setPercent(percentRef.current)
      }
      scheduleSave()
    }

    const applySettings = (v: FolViewElement) => {
      if (!v.renderer) return
      fixedLayoutRef.current = v.isFixedLayout === true || isFixedLayoutRenderer(v.renderer)
      setFixedLayout(fixedLayoutRef.current)
      // page-turn animation: set before the fixed-layout early return so
      // fixed-layout books get it too. 'animated' enables foliate's smooth
      // scroll turn as the fallback on engines without View Transitions
      // (empty turn-style value = off in the paginator)
      const turnStyle = settingsRef.current.pageTurnAnimation
      v.renderer.setAttribute('turn-style', turnStyle === 'none' ? '' : turnStyle)
      if (turnStyle !== 'none') v.renderer.setAttribute('animated', '')
      else v.renderer.removeAttribute('animated')
      if (fixedLayoutRef.current) {
        v.renderer.setAttribute('zoom', fixedLayoutZoomAttribute(settingsRef.current.zoom))
        return
      }
      // use refs — this closure outlives renders and must apply the CURRENT
      // settings when a new section loads (stale CSS was reverting font
      // size / texture on every page turn)
      const s = settingsRef.current
      const dark = isDarkMode(s.themeMode, prefersDarkRef.current)
      v.renderer.setStyles?.(buildReaderCSS(s, dark, fontsRef.current))
      v.renderer.setAttribute('flow', s.flow)
      v.renderer.setAttribute('gap', `${s.gap}%`)
      v.renderer.setAttribute('max-inline-size', `${s.pageWidth}px`)
      v.renderer.setAttribute('max-column-count', `${s.maxColumnCount}`)
      v.renderer.setAttribute('max-block-size', `${s.maxBlockSize}px`)
    }

    const flushSave = () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      const cfi = lastCfi.current
      if (cfi) void saveProgress(book.id, cfi, percentRef.current)
    }

    const onDrawAnnotation = (e: Event) => {
      const { draw, annotation } = (e as CustomEvent).detail as {
        draw: (func: unknown, opts: unknown) => void
        annotation: FolAnnotation
      }
      // note bubble: a small dot at the start of a noted highlight/underline;
      // highlights honour the user's translucency slider
      type RectLike = { left: number; top: number; bottom: number }
      const opacity = settingsRef.current.highlightOpacity
      const bubble = (
        base: (rects: RectLike[], options?: Record<string, unknown>) => Node,
        kind: 'highlight' | 'line',
      ) =>
        (rects: RectLike[], options?: Record<string, unknown>): Node => {
          const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
          g.append(base(rects, options))
          if (kind === 'highlight' && opacity < 1) {
            g.setAttribute('fill-opacity', String(opacity))
          }
          if (annotation.note && rects.length) {
            const { left, top, bottom } = rects[0]!
            const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
            c.setAttribute('cx', String(Math.max(left + 4, left - 9)))
            c.setAttribute('cy', String((top + bottom) / 2))
            c.setAttribute('r', '4')
            c.setAttribute('fill', (options?.color as string | undefined) ?? '#f7c948')
            g.append(c)
          }
          return g
        }
      if (annotation.style === 'squiggly') {
        draw(bubble(Overlayer.squiggly, 'line'), { color: annotation.color ?? '#4ade80' })
      } else if (annotation.type === 'underline') {
        draw(bubble(Overlayer.underline, 'line'), { color: annotation.color ?? '#9a9892' })
      } else {
        draw(bubble(Overlayer.highlight, 'highlight'), { color: annotation.color ?? '#f7c948' })
      }
    }

    const onShowAnnotation = (e: Event) => {
      const { value, range } = (e as CustomEvent).detail as {
        value: string
        range?: Range
      }
      // stale-event guard: showAnnotation's event for a SUPERSEDED
      // navigation (rapid sidebar clicks) may fire after the newer one
      // landed — only the latest requested navigation may open a popup
      const expected = navCfiRef.current
      if (expected !== null) {
        if (expected !== value) return
        navCfiRef.current = null
      }
      const anno = notebookRef.current.annotations.find(a => a.cfi === value)
      if (!anno) return
      // A highlight tap and a late Android selection event can arrive in
      // either order. The annotation editor and selection actions are one
      // menu at a time, never two overlapping floating menus.
      setMarkup(null)
      markupRef.current = null
      closeAidPopups()
      // a notebook jump from the mobile sidebar opens this editor while the
      // fullscreen sidebar still covers the screen — drop the sidebar so the
      // editor is actually visible (desktop keeps its side panel open)
      if (window.matchMedia('(max-width: 880px)').matches) setSidebarTab(null)
      const doc = range?.startContainer.ownerDocument
      const frame = doc?.defaultView?.frameElement as HTMLElement | null
      const rect = range?.getBoundingClientRect()
      const fr = frame?.getBoundingClientRect()
      setNotePop({
        x: (fr?.left ?? 0) + (rect?.left ?? 0) + (rect?.width ?? 0) / 2,
        // drop the popup BELOW the highlight so it never covers it (the
        // clamp flips it above the highlight's TOP when there is no room)
        y: (fr?.top ?? 0) + (rect?.bottom ?? 0) + 10,
        aboveY: (fr?.top ?? 0) + (rect?.top ?? 0),
        annotation: anno,
      })
    }

    const onCreateOverlay = (e: Event) => {
      const viewEl = viewRef.current
      if (!viewEl || !readyRef.current) return
      // a section's overlayer was just created (the section is loaded and
      // visible) — draw only ITS annotations; marking others "drawn" while
      // their section is unloaded was why notebook jumps showed no highlight
      const { index } = (e as CustomEvent).detail as { index?: number }
      if (index != null) {
        drawnRef.current.delete(index)
        globalDrawnRef.current.delete(index)
        redrawSectionAnnotations(viewEl, index)
        // Readest-style healing: verify THIS section's annotations anchor on
        // the right text (a re-downloaded edition can leave CFIs pointing at
        // the wrong nodes) and re-anchor broken ones by text search
        const doc = viewEl.renderer?.getContents().find(c => c.index === index)?.doc
        if (doc) verifySectionAnnotations(index)
      }
    }

    const cancelSelectionTimers = () => {
      if (markTimer !== null) {
        window.clearTimeout(markTimer)
        markTimer = null
      }
      if (touchTimer !== null) {
        window.clearTimeout(touchTimer)
        touchTimer = null
      }
    }

    const onPageLoad = (e: Event) => {
      const { doc, index } = (e as CustomEvent<{ doc?: Document; index: number }>).detail
      if (!doc) return
      cleanupPageListeners?.()
      cleanupPageListeners = null
      cancelSelectionTimers()
      const generation = ++selectionGeneration
      currentDocRef.current = doc
      setMarkup(null)
      applyProofreadRules(doc, proofreadRulesRef.current)
      // book CSS with !important + a class beats the stylesheet flatten; the
      // inline re-assertion is the only thing that reliably wins (see
      // flattenBookTypography) — the reader's font choice is not a suggestion
      flattenBookTypography(doc)
      // A load event only means a document became available. It is not proof
      // that this is the visible section (fixed-layout spreads can load more
      // than one document), so atmosphere is requested from relocate below.
      if (sectionIndexRef.current === index) maybeFetchMood(index, doc)
      const isCurrent = () => generation === selectionGeneration
        && currentDocRef.current === doc
        && (!doc.defaultView?.frameElement || (doc.defaultView.frameElement as HTMLElement).isConnected)
      const showSelection = (attempt = 0) => {
        if (!isCurrent()) {
          setMarkup(null)
          return
        }
        // a grip drag owns the live selection right now — the selection
        // toolbar must not pop up while the user is still resizing
        if (handleDragRef.current) return
        const sel = doc.getSelection()
        if (!sel || sel.isCollapsed || !sel.rangeCount) {
          // Android may publish the completed range shortly after touchend.
          // Probe briefly instead of making the user scroll to trigger a new
          // selectionchange event.
          if (attempt < (coarsePointer() ? 8 : 5)) {
            markTimer = window.setTimeout(() => {
              markTimer = null
              showSelection(attempt + 1)
            }, coarsePointer() ? 40 : 100)
            return
          }
          setMarkup(null)
          return
        }
        const range = sel.getRangeAt(0)
        const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0)
        const rect = rects[0] ?? range.getBoundingClientRect()
        if (!rect.width || !rect.height) {
          if (attempt < (coarsePointer() ? 8 : 5)) {
            markTimer = window.setTimeout(() => {
              markTimer = null
              showSelection(attempt + 1)
            }, coarsePointer() ? 40 : 100)
            return
          }
          setMarkup(null)
          return
        }
        const frame = doc.defaultView?.frameElement as HTMLElement | null
        const fr = frame?.getBoundingClientRect()
        if (!fr) {
          setMarkup(null)
          return
        }
        setNotePop(null)
        notePopRef.current = false
        closeAidPopups()
        setMarkup({
          x: fr.left + rect.left + rect.width / 2,
          // anchor BELOW the selection, not at its top — anchoring at the
          // top put the floating toolbar on top of the selected text and
          // blocked it from view; below+14 gives a clean gap under the
          // highlight, and the clamp flips it above the selection when
          // there is no room below
          y: fr.top + rect.bottom,
          index,
          // static snapshot: the live range moves with the selection (and
          // some browsers collapse it on deselect) — freeze it here so
          // every toolbar action sees the original boundaries
          range: range.cloneRange(),
        })
      }
      const onMouseUp = () => showSelection()
      const onSelectionChange = () => {
        if (!isCurrent()) return
        if (markTimer !== null) window.clearTimeout(markTimer)
        const scheduled = generation
        markTimer = window.setTimeout(() => {
          markTimer = null
          if (touchDown || scheduled !== selectionGeneration) return
          onMouseUp()
        }, coarsePointer() ? 32 : 120)
      }
      const onTouchStart = () => {
        if (!isCurrent()) return
        touchDown = true
        touchStartAt = Date.now()
        longPressMove = false
        if (touchTimer !== null) {
          window.clearTimeout(touchTimer)
          touchTimer = null
        }
      }
      const onTouchEnd = () => {
        if (!isCurrent()) return
        touchDown = false
        touchStartAt = 0
        longPressMove = false
        if (touchTimer !== null) window.clearTimeout(touchTimer)
        const scheduled = generation
        touchTimer = window.setTimeout(() => {
          touchTimer = null
          if (scheduled === selectionGeneration) onMouseUp()
        }, coarsePointer() ? 32 : 220)
      }
      // foliate pans the column strip itself on touchmove. During a
      // long-press text selection that fights the browser: the strip slides
      // mid-drag and snaps to a page on release, so the page visibly breaks
      // in the middle and the selection lands on the wrong text. Swallow the
      // move before foliate's own (bubble) listener sees it while the
      // gesture is a selection — but never preventDefault, so the browser
      // still extends the selection.
      const onDocTouchMoveGuard = (e: TouchEvent) => {
        if (!isCurrent()) return
        if (!longPressMove && touchStartAt && Date.now() - touchStartAt > 250) {
          longPressMove = true
          markupRef.current = null
          setMarkup(null)
        }
        const sel = doc.getSelection()
        if (longPressMove || (sel && !sel.isCollapsed)) e.stopImmediatePropagation()
      }
      doc.addEventListener('mouseup', onMouseUp)
      doc.addEventListener('selectionchange', onSelectionChange)
      doc.addEventListener('touchstart', onTouchStart, { passive: true })
      doc.addEventListener('touchend', onTouchEnd, { passive: true })
      doc.addEventListener('touchmove', onDocTouchMoveGuard, { capture: true, passive: true })
      // suppress the browser's native selection menu (copy/share) inside
      // the book — our toolbar IS the selection menu
      const onDocContextMenu = (e: Event) => e.preventDefault()
      doc.addEventListener('contextmenu', onDocContextMenu)
      // stash the click target for onLink: foliate's link event fires from
      // its own click listener (registered before ours), and it must know
      // whether the press landed on zoomable media
      const onDocClickCapture = (e: MouseEvent) => { clickTargetRef.current = e.target }
      doc.addEventListener('click', onDocClickCapture, true)

      // Tap-zone actions wait out the double-click window: a double-click on
      // a word is word selection in every other reading app, and the first
      // click of that pair must not flip the page (or toggle the chrome)
      // before the dblclick event arrives. A lone tap runs a beat later —
      // imperceptible for page turns, and the second click of a pair
      // (e.detail >= 2) never queues an action at all.
      let pendingTap: number | null = null
      const runTap = (action: () => void) => {
        if (pendingTap !== null) window.clearTimeout(pendingTap)
        pendingTap = window.setTimeout(() => {
          pendingTap = null
          action()
        }, TAP_DOUBLE_CLICK_GRACE_MS)
      }
      const onDocDblClick = () => {
        if (pendingTap !== null) {
          window.clearTimeout(pendingTap)
          pendingTap = null
        }
        // the browser's own dblclick has selected the word under the cursor;
        // the mouseup/selectionchange handlers surface the toolbar for it
      }
      doc.addEventListener('dblclick', onDocDblClick)

      const onDocClick = (e: MouseEvent) => {
        // any tap in the book cancels a pending sidebar/browse navigation's
        // popup expectation (stale show-annotation events must not fire)
        navCfiRef.current = null
        if (e.detail === 0) return
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
        // the second click of a double-click must not queue another tap-zone
        // action — the dblclick handler below selects the word instead
        if (e.detail >= 2) return
        const sel = doc.getSelection()
        if (sel && !sel.isCollapsed) return
        const target = e.target as HTMLElement
        // footnote links win over media — a footnote's thumbnail still pops its note
        const anchor = target.closest('a') as HTMLAnchorElement | null
        if (anchor && isFootnoteLink(anchor)) return
        // tapping an image/table zooms it fullscreen; a page-filling one
        // rides the tap zones below (the center/menu slot opens it while the
        // sides keep turning pages — Readest #6424). Sub-40px icons and
        // fixed-layout page images aren't media.
        let media = fixedLayoutRef.current ? null : detectMediaTarget(target)
        let mediaFills = false
        if (media) {
          const fit = classifyMediaFit(media.el, doc)
          if (fit === 'small') media = null
          else mediaFills = fit === 'page'
        }
        if (media && !mediaFills) {
          // a running auto-scroll pauses behind the viewer — its page-turn
          // would unload the section the viewer is paging through
          if (autoOnRef.current) setAutoPaused(true)
          runTap(() => void openMedia(media, doc, index))
          return
        }
        // interactive elements keep working even while auto-scroll runs —
        // otherwise footnote links / highlights become unreachable
        if (!media && (anchor || target.closest('svg'))) return
        const a = tapActionsRef.current
        if (!media && autoOnRef.current) {
          runTap(() => setAutoPaused(p => !p))
          return
        }
        // a tap on a drawn highlight/underline already opened its editor
        // (foliate emits show-annotation for it) — it must not ALSO drive the
        // tap zones, or tapping a highlight mid-page flips the page
        const tapView = viewRef.current
        if (!media && tapView && tapHitsAnnotation(tapView, index, e)) return
        const menuSlot = () => {
          // full-bleed media has nowhere else to tap: with the chrome hidden
          // the tap reveals it (the escape hatch); with the chrome up it
          // opens the zoom viewer
          if (media && !menuHiddenRef.current) {
            if (autoOnRef.current) setAutoPaused(true)
            void openMedia(media, doc, index)
            return
          }
          a.menu()
        }
        // touch screens (Android PWA): no tap-zone page gestures — a small
        // screen misreads edge taps, so a tap only toggles the chrome
        if (window.matchMedia('(pointer: coarse)').matches) {
          runTap(menuSlot)
          return
        }
        if (tapZonesRef.current === 'off') {
          runTap(menuSlot)
          return
        }
        const frame = doc.defaultView?.frameElement as HTMLElement | null
        const fr = frame?.getBoundingClientRect()
        if (!fr || !fr.width || !fr.height) return
        // foliate expands the section iframe to the FULL flow width
        // (pageCount × pageWidth — tens of thousands of px on long chapters)
        // while e.clientX stays in iframe coordinates, so flow-based thirds
        // are displaced by the scroll position and edge taps misfire. Compute
        // the zones from the visible viewport: the intersection of the frame
        // with the parent window.
        const pvW = doc.defaultView?.parent?.innerWidth ?? fr.width
        const pvH = doc.defaultView?.parent?.innerHeight ?? fr.height
        const vLeft = Math.max(0, -fr.left)
        const vTop = Math.max(0, -fr.top)
        const vW = Math.min(fr.width, pvW - fr.left) - vLeft
        const vH = Math.min(fr.height, pvH - fr.top) - vTop
        if (vW <= 0 || vH <= 0) return
        const x = e.clientX - vLeft
        const y = e.clientY - vTop
        const col = x < vW / 3 ? 0 : x < (vW * 2) / 3 ? 1 : 2
        const row = y < vH / 3 ? 0 : y < (vH * 2) / 3 ? 1 : 2
        if (tapZonesRef.current === 'sides') {
          if (col === 0) runTap(a.prev)
          else if (col === 2) runTap(a.next)
          else runTap(menuSlot)
          return
        }
        if (col === 0) runTap(a.prev)
        else if (col === 2) runTap(a.next)
        else if (row === 0) runTap(a.toc)
        else if (row === 2) runTap(a.settings)
        else runTap(menuSlot)
      }
      doc.addEventListener('click', onDocClick)

      // Readest wheel-to-page-flip: in paginated flow a wheel gesture turns
      // one page (accumulated-travel detector swallows trackpad momentum);
      // scrolled flow scrolls natively and ctrl+wheel zooms as usual
      const onDocWheel = (e: WheelEvent) => {
        if (e.ctrlKey) return
        if (settingsRef.current.flow !== 'paginated') return
        const flip = wheelDetectorRef.current?.feed({
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          timeStamp: e.timeStamp,
        })
        if (flip) {
          if (flip.deltaY > 0 || flip.deltaX > 0) safeNav(() => view.goRight())
          else safeNav(() => view.goLeft())
        }
      }
      doc.addEventListener('wheel', onDocWheel, { passive: true })

      const onFrameKey = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        const view = viewRef.current
        if (!view) return
        // overlays own the keyboard — their handlers listen on the parent
        // window (capture phase), which never sees iframe events. Forward
        // instead of turning pages behind the overlay.
        if (rsvpModeRef.current || paraModeRef.current || standbyRef.current
          || readerPanelRef.current || markupRef.current || mediaViewerRef.current) {
          window.dispatchEvent(new KeyboardEvent(e.type, {
            key: e.key,
            code: e.code,
            shiftKey: e.shiftKey,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            metaKey: e.metaKey,
            repeat: e.repeat,
            bubbles: true,
            cancelable: true,
          }))
          return
        }
        // Space is the ONE TTS pause/resume control — never pages (the
        // wheel flips pages). RSVP's overlay owns Space while open (its
        // capture handler stops propagation on the forwarded event).
        // Ignore key auto-repeat: holding Space would otherwise toggle
        // pause→resume→pause and land unpredictably ("Space does nothing").
        if (e.key === ' ' && !e.repeat && !rsvpModeRef.current && !paraModeRef.current && ttsSessionRef.current) {
          e.preventDefault()
          ttsToggleRef.current()
          return
        }
        if (e.key === 'ArrowLeft') { e.preventDefault(); safeNav(() => view.goLeft()) }
        else if (e.key === 'ArrowRight') { e.preventDefault(); safeNav(() => view.goRight()) }
        else if (e.key === '?') setHelpOpen(true)
        else if (e.key.toLowerCase() === 'b') toggleCurrentBookmark()
        else if (e.key.toLowerCase() === 'a') toggleAutoScroll()
      }
      doc.addEventListener('keydown', onFrameKey)
        cleanupPageListeners = () => {
        doc.removeEventListener('mouseup', onMouseUp)
        doc.removeEventListener('selectionchange', onSelectionChange)
        doc.removeEventListener('touchstart', onTouchStart)
        doc.removeEventListener('touchend', onTouchEnd)
        doc.removeEventListener('touchmove', onDocTouchMoveGuard, { capture: true })
        doc.removeEventListener('contextmenu', onDocContextMenu)
        doc.removeEventListener('click', onDocClick)
        doc.removeEventListener('dblclick', onDocDblClick)
        doc.removeEventListener('click', onDocClickCapture, true)
        doc.removeEventListener('wheel', onDocWheel)
        doc.removeEventListener('keydown', onFrameKey)
        if (pendingTap !== null) { window.clearTimeout(pendingTap); pendingTap = null }
        touchDown = false
      }
    }

    const onLink = (e: Event) => {
      const detail = (e as CustomEvent).detail as { a: HTMLAnchorElement; href: string }
      if (!isFootnoteLink(detail.a)) {
        // media wrapped in a plain link zooms instead of following the link
        // — foliate schedules goTo from this cancelable event, so stop it
        // here (the click target is stashed by the capture listener; Readest #4757)
        if (!fixedLayoutRef.current && detectMediaTarget(clickTargetRef.current)) e.preventDefault()
        return
      }
      e.preventDefault()
      setFootnote({ a: detail.a, href: detail.href })
    }

    container.append(view)
    view.addEventListener('relocate', onRelocate)
    view.addEventListener('load', onPageLoad)
    view.addEventListener('draw-annotation', onDrawAnnotation)
    view.addEventListener('show-annotation', onShowAnnotation)
    view.addEventListener('create-overlay', onCreateOverlay)
    view.addEventListener('link', onLink)

    void (async () => {
      try {
        // multi-device sync: the library list copy can be minutes old — pull
        // the freshest progress from the server so a book continued on
        // another device resumes exactly there
        let startCfi = book.progress_cfi ?? null
        try {
          const fresh = await getBookProgress(book.id)
          if (fresh.cfi) {
            startCfi = fresh.cfi
            lastCfi.current = fresh.cfi
            setLocationCfi(fresh.cfi)
          }
          // the percent/band figures must not wait for the first relocate: the
          // library list copy can be a whole session behind on a second device
          if (fresh.fraction != null && Number.isFinite(fresh.fraction)) {
            percentRef.current = safeReaderFraction(fresh.fraction)
            setPercent(safeReaderFraction(fresh.fraction))
          }
          if (typeof fresh.secondsPerBook === 'number' && Number.isFinite(fresh.secondsPerBook)) {
            setPaceSeconds(fresh.secondsPerBook)
          }
        } catch { /* server unreachable — fall back to the list copy */ }
        await view.open(assetUrl(book.file_url))
        if (!view.renderer) return
        view.renderer.addEventListener('relocate', onRendererRelocate)
        try {
          await view.init({
            lastLocation: startCfi ?? undefined,
            showTextStart: !startCfi,
          })
        } catch (err) {
          // a broken section in the saved progress can make foliate's init
          // throw — retry from the start of the book
          console.warn('Book init failed, retrying from the start', err)
          await view.init({ showTextStart: true })
        }
        applySettings(view)
        readyRef.current = true
        setViewReady(true)
      } catch (err) {
        console.error('Failed to open book', err)
        setOpenError(err instanceof Error ? err.message : 'Could not open this book')
      }
    })()

    return () => {
      selectionGeneration++
      cleanupPageListeners?.()
      cleanupPageListeners = null
      cancelSelectionTimers()
      currentDocRef.current = null
      flushSave()
      if (restyleTimerRef.current !== null) {
        window.clearTimeout(restyleTimerRef.current)
        restyleTimerRef.current = null
      }
      // a book switch (deep link while reading) or exiting to the library
      // must end the reading session — otherwise TTS keeps speaking and
      // advanceSection resolves against the NEW book's sections
      tts.stop()
      closeRsvp()
      setParaMode(null)
      paraRef.current = null
      paraModeRef.current = null
      view.remove()
      viewRef.current = null
      readyRef.current = false
      setViewReady(false)
      fixedLayoutRef.current = false
      setFixedLayout(false)
      drawnRef.current.clear()
      globalDrawnRef.current.clear()
      annotationSyncRef.current.clear()
    }
  }, [book.id])

  // re-apply settings when they change — debounced so slider drags (font
  // size, line height, page width, gap…) don't re-paginate on every tick
  useEffect(() => {
    const view = viewRef.current
    const renderer = view?.renderer
    if (!renderer) return
    const apply = () => {
      // the view may have been replaced (book switch) or a section is
      // mid-teardown — never restyle a dead renderer: foliate's paginator
      // crashes with 'this.document is null' on a detached iframe
      const v = viewRef.current
      const r = v?.renderer
      if (!r || !readyRef.current) return
      try {
        const fixed = v.isFixedLayout === true || isFixedLayoutRenderer(r)
        const turnStyle = settings.pageTurnAnimation
        r.setAttribute('turn-style', turnStyle === 'none' ? '' : turnStyle)
        if (turnStyle !== 'none') r.setAttribute('animated', '')
        else r.removeAttribute('animated')
        if (fixed) {
          fixedLayoutRef.current = true
          setFixedLayout(true)
          r.setAttribute('zoom', fixedLayoutZoomAttribute(settings.zoom))
        } else {
          fixedLayoutRef.current = false
          setFixedLayout(false)
          r.setStyles?.(buildReaderCSS(settings, isDark, fonts.fonts))
          r.setAttribute('flow', settings.flow)
          r.setAttribute('gap', `${settings.gap}%`)
          r.setAttribute('max-inline-size', `${settings.pageWidth}px`)
          r.setAttribute('max-column-count', `${settings.maxColumnCount}`)
          r.setAttribute('max-block-size', `${settings.maxBlockSize}px`)
        }
        } catch { /* renderer mid-teardown */ }
        // layout changed (fonts/margins/flow/zoom) — section fractions move
        setLayoutNonce(n => n + 1)
      }
    restyleTimerRef.current = window.setTimeout(apply, 120)
    return () => {
      if (restyleTimerRef.current !== null) {
        window.clearTimeout(restyleTimerRef.current)
        restyleTimerRef.current = null
      }
    }
  }, [
    settings.fontFamily, settings.fontSize, settings.lineHeight,
    settings.theme, settings.themeMode, settings.customThemes,
    settings.zoom,
    settings.pageWidth, settings.gap,
    settings.wordSpacing, settings.letterSpacing, settings.textIndent,
    settings.paragraphMargin, settings.fullJustification, settings.hyphenation,
    settings.pageMarginTop, settings.pageMarginBottom,
    settings.pageMarginLeft, settings.pageMarginRight,
    settings.maxColumnCount, settings.maxBlockSize,
    settings.flow, settings.pageTurnAnimation, isDark, fonts.fonts,
  ])

  useEffect(() => {
    if (!viewReady || fixedLayout) return
    const renderer = viewRef.current?.renderer
    if (!renderer?.setPageMaterial) return
    const frame = requestAnimationFrame(() => {
      try {
        renderer.setPageMaterial?.(buildReaderMaterialCSS(settings, isDark))
      } catch { /* renderer mid-teardown */ }
    })
    return () => cancelAnimationFrame(frame)
  }, [
    viewReady, fixedLayout, settings.texture, settings.textureOpacity,
    settings.textureScale, settings.pageDepth, settings.theme,
    settings.themeMode, settings.customThemes, isDark,
  ])

  useEffect(() => {
    if (!viewReady) return
    let frame = 0
    const reflow = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const view = viewRef.current
        if (!view?.renderer || !fixedLayoutRef.current) return
        const cfi = lastCfi.current
        const currentIndex = sectionIndexRef.current
        const currentCfi = view.currentLocation?.cfi ?? cfi
        view.renderer.setAttribute('zoom', fixedLayoutZoomAttribute(settingsRef.current.zoom))
        if (currentCfi && currentIndex != null) {
          void view.goTo(currentCfi).catch(() => {
            void view.goTo(currentIndex)
          })
        }
      })
    }
    window.addEventListener('resize', reflow)
    window.addEventListener('orientationchange', reflow)
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', reflow)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', reflow)
      window.removeEventListener('orientationchange', reflow)
      viewport?.removeEventListener('resize', reflow)
    }
  }, [viewReady])

  // reading-time heartbeat for stats — accrues only *visible, active* time:
  // hidden tabs, standby and idle stretches (no page turn, tap, key or
  // narration for 3 minutes) stop the clock, so leaving the reader open on
  // a page doesn't quietly inflate the reading time. The server keeps per-
  // day rows, so the small flushes land on the right day as it ticks over
  // midnight while reading.
  useEffect(() => {
    const IDLE_MS = 3 * 60_000
    const FLUSH_MS = 30_000
    let acc = 0
    let last = Date.now()
    // each heartbeat carries the current progress fraction: the server uses
    // it to measure the forward progress those seconds bought (accurate even
    // for a book opened mid-way) and returns the refreshed time-left pace
    const flush = (seconds: number) => {
      void heartbeatReading(book.id, seconds, percentRef.current, pageTotalRef.current)
        .then(result => {
          if (result && typeof result.secondsPerBook === 'number'
            && Number.isFinite(result.secondsPerBook)) {
            setPaceSeconds(result.secondsPerBook)
          }
        })
        .catch(() => {})
    }
    const tick = () => {
      const now = Date.now()
      if (document.visibilityState === 'visible'
        && !standbyRef.current
        && (ttsActiveRef.current || now - lastActivityRef.current < IDLE_MS)) {
        acc += now - last
      }
      last = now
      if (acc >= FLUSH_MS) {
        flush(Math.round(acc / 1000))
        acc = 0
      }
    }
    const interval = window.setInterval(tick, 5_000)
    return () => {
      window.clearInterval(interval)
      // closing the book flushes the counted tail (15s+); shorter snippets
      // are drive-by opens and intentionally don't count
      if (acc >= 15_000) flush(Math.round(acc / 1000))
    }
  }, [book.id])

  // keep the screen awake while reading (re-acquires when tab becomes visible)
  useEffect(() => {
    if (!settings.keepScreenOn || !('wakeLock' in navigator)) return
    let sentinel: WakeLockSentinel | null = null
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        sentinel = await navigator.wakeLock.request('screen')
      } catch { /* permission denied / unsupported */ }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire()
      else if (sentinel) {
        void sentinel.release().catch(() => {})
        sentinel = null
      }
    }
    void acquire()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if (sentinel) void sentinel.release().catch(() => {})
    }
  }, [settings.keepScreenOn])

  // keep foliate overlays in sync with the notebook: redraw every section
  // that is currently loaded AND has an overlayer (unloaded sections draw
  // when they load, via create-overlay — marking them here would no-op in
  // foliate's addAnnotation and the later create-overlay redraw would skip
  // them as already drawn)
  useEffect(() => {
    const view = viewRef.current
    if (!view || !viewReady) return
    const contents = view.renderer?.getContents() ?? []
    for (const c of contents) {
      if (c.doc && c.overlayer && c.index != null) redrawSectionAnnotations(view, c.index)
    }
  }, [viewReady, notebook.annotations])

  // keyboard navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (mediaViewerRef.current) { closeMedia(); return }
        if (handleDragRef.current) { cancelHandleDrag(); return }
        if (browseRef.current) { setBrowse(null); return }
        if (readerPanelRef.current) return // the bottom sheet handles its own Escape
        if (quoteTextRef.current) { setQuoteText(null); return }
        if (markupRef.current) { setMarkup(null); return }
        if (settingsOpenRef.current) {
          setSettingsOpen(false)
          return
        }
        if (sidebarRef.current) {
          setSidebarTab(null)
          return
        }
        if (helpRef.current) { setHelpOpen(false); return }
        if (footnoteOpenRef.current) { setFootnote(null); return }
        if (characterPopRef.current) { setCharacterPop(null); return }
        if (aidsOpenRef.current) { setDictPop(null); setTransPop(null); return }
        if (proofRulesOpenRef.current) { setProofRulesOpen(false); return }
        if (proofPopRef.current) { setProofPop(null); return }
        if (notePopRef.current) { setNotePop(null); return }
        if (moodMenuOpenRef.current) { setMoodMenuOpen(false); return }
        if (menuHiddenRef.current) { setMenuHidden(false); return }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
          // don't hijack Ctrl+F while the user is typing in an input
          const tag = (e.target as HTMLElement)?.tagName
          if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
            e.preventDefault()
            setSidebarTab('search')
          }
        }
        return
      }
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      // Space is the ONE TTS pause/resume control — it works anywhere
      // (even with the chrome hidden) but never turns pages (the wheel
      // flips pages) and never fires while typing or activating an
      // interactive element. RSVP's overlay owns Space while open.
      // Ignore key auto-repeat: holding Space would otherwise toggle
      // pause→resume→pause and land unpredictably ("Space does nothing").
      if (e.key === ' ' && !e.repeat && !rsvpModeRef.current && !paraModeRef.current && ttsSessionRef.current
        && !(e.target as HTMLElement | null)?.closest?.('button, a, input, textarea, select, [contenteditable]')) {
        e.preventDefault()
        ttsToggleRef.current()
        return
      }
      // never turn pages behind an open overlay — keys must stay inside it
      if (settingsOpenRef.current || sidebarRef.current || helpRef.current
        || footnoteOpenRef.current || aidsOpenRef.current || proofRulesOpenRef.current
        || proofPopRef.current || notePopRef.current || markupRef.current
        || quoteTextRef.current || rsvpModeRef.current || paraModeRef.current
        || standbyRef.current || readerPanelRef.current || browseRef.current
        || mediaViewerRef.current) return
      const view = viewRef.current
      if (!view) return
      // Space no longer turns pages — the scroll wheel flips pages and
      // Space is reserved for the TTS pause control (handled above)
      if (e.key === 'ArrowLeft') safeNav(() => view.goLeft())
      else if (e.key === 'ArrowRight') safeNav(() => view.goRight())
      else if (e.key === '?') setHelpOpen(true)
      else if (e.key.toLowerCase() === 'b') toggleCurrentBookmark()
      else if (e.key.toLowerCase() === 'a') toggleAutoScroll()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // auto-scroll loop
  useEffect(() => {
    if (!autoOn || autoPaused || !viewReady) return
    let raf = 0
    let last = performance.now()
    let acc = 0
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      // A tab switch, mobile browser chrome animation, or layout reflow can
      // make one RAF gap very large. Cap it so recovery never becomes a
      // visible jump across the page.
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
      last = now
      const view = viewRef.current
      const renderer = view?.renderer
      if (!view || !renderer) return
      const speed = speedRef.current
      if (settingsRef.current.flow === 'scrolled') {
        scrollRendererBy(renderer, (speed / 100) * 40 * dt)
        const atEnd = renderer.viewSize > 0 && renderer.end != null
          && renderer.viewSize - renderer.end <= 2
        if (atEnd && !autoNavigationRef.current) {
          autoNavigationRef.current = true
          void Promise.resolve(view.next()).catch(() => {}).finally(() => {
            autoNavigationRef.current = false
          })
        }
      } else {
        acc += dt
        const interval = Math.max(0.8, 8 * (100 / speed))
        if (acc >= interval && !autoNavigationRef.current) {
          acc = 0
          autoNavigationRef.current = true
          void Promise.resolve(view.next()).catch(() => {}).finally(() => {
            autoNavigationRef.current = false
          })
        }
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [autoOn, autoPaused, viewReady])

  // standby sleep timer
  const clearStandby = () => {
    if (standbyTimerRef.current !== null) {
      window.clearTimeout(standbyTimerRef.current)
      standbyTimerRef.current = null
    }
  }
  const resetStandby = () => {
    clearStandby()
    const minutes = settingsRef.current.standbyMinutes
    if (minutes > 0 && !standbyFiredRef.current) {
      standbyTimerRef.current = window.setTimeout(() => {
        standbyFiredRef.current = true
        setStandby(true)
        stopAutoScroll()
      }, minutes * 60000)
    }
  }
  useEffect(() => {
    resetStandby()
    const onActivity = () => {
      bumpActivity()
      if (standbyRef.current) {
        // any key or pointer wakes the reader — a dead tap must not be
        // the only way back
        setStandby(false)
        standbyFiredRef.current = false
        resetStandby()
      } else {
        resetStandby()
      }
    }
    window.addEventListener('keydown', onActivity)
    window.addEventListener('pointerdown', onActivity)
    return () => {
      window.removeEventListener('keydown', onActivity)
      window.removeEventListener('pointerdown', onActivity)
      clearStandby()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.standbyMinutes])

  const stopAutoScroll = () => {
    autoOnRef.current = false
    setAutoOn(false)
    setAutoPaused(false)
    const previousFlow = autoFlowRef.current
    autoFlowRef.current = null
    if (previousFlow && settingsRef.current.flow !== previousFlow) {
      onSettingsChange({ flow: previousFlow })
    }
  }

  const toggleAutoScroll = () => {
    if (autoOnRef.current) {
      stopAutoScroll()
      return
    }
    // auto-scroll and read-aloud both drive the scroll position — running
    // them together turns the page into a tug-of-war
    if (tts.active) tts.stop()
    autoFlowRef.current = settingsRef.current.flow
    autoOnRef.current = true
    setAutoPaused(false)
    if (settingsRef.current.flow !== 'scrolled') onSettingsChange({ flow: 'scrolled' })
    setAutoOn(true)
  }

  const go = (dir: 'left' | 'right') => {
    const view = viewRef.current
    if (!view) return
    haptic(6)
    if (dir === 'left') safeNav(() => view.goLeft())
    else safeNav(() => view.goRight())
  }

  // foliate can throw/reject when a section fails to load (e.g. a broken
  // spine entry) — never let that become an uncaught error
  const safeNav = (fn: () => Promise<unknown> | unknown) => {
    try {
      void Promise.resolve(fn()).catch(() => {})
    } catch { /* sync throw — broken section */ }
  }

  // keep foliate overlays in sync with the notebook — per loaded section
  const redrawSectionAnnotations = (view: FolViewElement, index: number) => {
    const previous = annotationSyncRef.current.get(index) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(async () => {
      const desired = notebookRef.current.annotations.filter(a => {
        try { return view.resolveNavigation(a.cfi)?.index === index } catch { return false }
      }).map(a => ({
        ...a,
        signature: JSON.stringify([a.cfi, a.kind, a.style, a.color, a.note, a.excerpt]),
      }))
      const drawn = drawnRef.current.get(index) ?? new Map<string, DrawnAnnotation>()
      const plan = planAnnotationOverlaySync(drawn.values(), desired)
      for (const old of plan.remove) {
        try {
          await view.deleteAnnotation({ type: old.type, value: old.cfi })
          drawn.delete(old.id)
        } catch { /* section may be tearing down; retry on the next redraw */ }
      }
      for (const a of plan.add) {
        if (drawn.has(a.id)) continue
        const entry: DrawnAnnotation = { id: a.id, cfi: a.cfi, type: a.kind, signature: a.signature }
        drawn.set(a.id, entry)
        try {
          await view.addAnnotation(toFolAnnotation(a))
        } catch {
          if (drawn.get(a.id)?.signature === a.signature) drawn.delete(a.id)
        }
      }
      drawnRef.current.set(index, drawn)
      drawGlobalsForSection(view, index)
    })
    annotationSyncRef.current.set(index, current)
    void current.then(
      () => {
        if (annotationSyncRef.current.get(index) === current) annotationSyncRef.current.delete(index)
      },
      () => {
        if (annotationSyncRef.current.get(index) === current) annotationSyncRef.current.delete(index)
      },
    )
  }

  // "apply to every occurrence": global annotations fan out one overlay per
  // text match in each loaded section (Readest globalAnnotations port —
  // synthetic keys that can never collide with real CFIs)
  const drawGlobalsForSection = (view: FolViewElement, index: number) => {
    const content = view.renderer?.getContents().find(c => c.index === index)
    const doc = content?.doc
    const overlayer = content?.overlayer
    if (!doc || !overlayer) return
    // stale fan-outs first: the annotation was deleted, un-globaled, or its
    // text changed since the last draw
    const prev = globalDrawnRef.current.get(index)
    if (prev) {
      for (const k of prev) {
        try { (overlayer as { remove: (key: string) => void }).remove(k) } catch { /* gone with the section */ }
      }
    }
    const next = new Set<string>()
    for (const a of notebookRef.current.annotations) {
      if (!a.global) continue
      const text = (a.excerpt ?? '').replace(/\s+/g, ' ').trim()
      if (text.length < 3) continue
      const color = highlightColorHex(a.color)
      const drawFn = a.style === 'squiggly'
        ? Overlayer.squiggly
        : a.kind === 'underline' ? Overlayer.underline : Overlayer.highlight
      for (const { key, range } of findGlobalMatches(doc, a.cfi, index, text)) {
        next.add(key)
        try {
          (overlayer as {
            add: (key: string, range: Range, draw: unknown, options: Record<string, unknown>) => void
          }).add(key, range, drawFn, { color })
        } catch { /* node vanished mid-walk */ }
      }
    }
    globalDrawnRef.current.set(index, next)
  }

  // foliate's deselect walks every loaded section doc and calls
  // doc.defaultView.getSelection() — defaultView is null while an iframe is
  // being torn down (rapid page turn right after selecting), which throws
  // out of the click handler and silently loses the annotation
  const safeDeselect = (view: FolViewElement) => {
    try { view.deselect() } catch { /* torn-down section iframe */ }
  }

  const normalizeWordForCast = (value: string): string => value
    .toLowerCase()
    .replace(/["'’`]/g, '')
    .replace(/[.,;:!?()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  // ---- floating-menu ownership ----
  // Every floating surface (selection toolbar, annotation editor, lookup,
  // translate, proofread, footnote, mood menu) is mutually exclusive: only
  // one may be visible at a time. openers close the others through these
  // helpers instead of hand-picking clears — the hand-picked lists were how
  // two menus ended up stacked (Ask AI left the toolbar up, a new selection
  // overlapped an open lookup popup).
  const closeAidPopups = () => {
    setDictPop(null)
    setTransPop(null)
    setProofPop(null)
    setFootnote(null)
    setCharacterPop(null)
  }
  const closeFloatingMenus = () => {
    setMarkup(null)
    setNotePop(null)
    closeAidPopups()
    setMoodMenuOpen(false)
    if (viewRef.current) safeDeselect(viewRef.current)
  }

  // ---- Readest-style CFI healing ----
  // imported annotations can carry CFIs from a different edition of the
  // book (a re-downloaded EPUB shifts the node numbering): verify each
  // annotation's anchor text against its excerpt and re-anchor broken ones
  // by whole-book text search — the same recovery Readest's import performs
  const normText = (s: string) => s.replace(/\s+/g, ' ').trim()

  const findCfiForText = async (view: FolViewElement, text: string): Promise<string | null> => {
    // a short distinctive prefix matches far more reliably than a long quote
    const q = normText(text).slice(0, 60).replace(/\s+\S*$/, '')
    if (q.length < 3) return null
    for await (const res of view.search({ query: q })) {
      if (typeof res === 'string') break
      if ('subitems' in res && res.subitems.length) return res.subitems[0]!.cfi
      if ('cfi' in res && res.cfi) return res.cfi
    }
    return null
  }

  const healAnnotation = async (view: FolViewElement, a: Annotation): Promise<void> => {
    const excerpt = normText(a.excerpt ?? '')
    if (!excerpt || excerpt.length < 3) return
    try {
      const r = view.resolveNavigation(a.cfi)
      const doc = r?.anchor
        ? view.renderer?.getContents().find(c => c.index === r.index)?.doc
        : undefined
      if (r?.anchor) {
        if (!doc) return // section not loaded — can't verify, don't guess
        const anchored = normText(String(r.anchor(doc)?.toString() ?? ''))
        if (anchored && (excerpt.startsWith(anchored) || anchored.startsWith(excerpt) || excerpt.includes(anchored))) {
          return // healthy
        }
      }
    } catch { /* anchor threw (offset beyond node) — heal below */ }
    try {
      const found = await findCfiForText(view, excerpt)
      if (found && found !== a.cfi) {
        await notebookRef.current.updateAnnotation(a.id, { cfi: found })
        console.info(`[heal] re-anchored "${excerpt.slice(0, 30)}" -> ${found.slice(0, 44)}`)
      }
    } catch (err) {
      console.warn('[heal] text search failed', err)
    }
  }

  const verifySectionAnnotations = (index: number) => {
    const view = viewRef.current
    if (!view) return
    for (const a of notebookRef.current.annotations) {
      try {
        if (view.resolveNavigation(a.cfi)?.index !== index) continue
      } catch { continue }
      void healAnnotation(view, a)
    }
  }

  const toggleCurrentBookmark = () => {
    const cfi = lastCfi.current
    if (!cfi) return
    const label = chapterLabelRef.current || 'Bookmark'
    void notebookRef.current.toggleBookmark(cfi, label)
  }

  const isBookmarked = locationCfi != null && notebook.isBookmarkedAt(locationCfi)

  // theatre mode: AI-attributed dialogue read in per-character voices.
  // The controller is created further down (after ensureBookIndex, which
  // it needs); the ref lets the useTTS call site below delegate to it.
  // With theatre off the resolver returns null and useTTS behaves exactly
  // as it did before this feature.
  const theatreRef = useRef<TheatreController | null>(null)
  const theatreResolver = (sentenceIndex: number, sentence: TTSSentence, section: number): string | null =>
    theatreRef.current?.resolveVoice(sentenceIndex, sentence, section) ?? null

  const tts = useTTS(
    viewRef.current,
    () => sectionIndexRef.current,
    book.language ?? undefined,
    settings.ttsRate,
    (rate: number) => onSettingsChange({ ttsRate: rate }),
    settings.ttsVoice,
    (voice: string) => onSettingsChange({ ttsVoice: voice }),
    settings.ttsSentenceGap,
    settings.ttsParagraphGap,
    (sec: number) => onSettingsChange({ ttsSentenceGap: sec }),
    (sec: number) => onSettingsChange({ ttsParagraphGap: sec }),
    locationCfi,
    () => visibleRangeRef.current,
    (word, sentence, pos) => {
      if (!rsvpModeRef.current?.speakOn) return
      setRsvpView({
        word: word?.text ?? null,
        sentence: sentence?.text ?? null,
        pos,
        label: chapterLabelRef.current || 'Book',
      })
    },
    (sentence, section) => {
      theatreRef.current?.markSentence(sentence, section)
      if (paraModeRef.current) paraFollowSentence(sentence.range, section)
    },
    // theatre paused: NO resolver argument at all — useTTS then runs its
    // original single-voice path, byte-for-byte as before the feature
    ...(THEATRE_PAUSED ? [] : [theatreResolver]),
  )

  // ---- reading atmosphere audio: mood-matched music that ducks under the
  // TTS voice and scales with the chapter's mood intensity ----
  const [moodMuted, setMoodMuted] = useState(false)
  const [moodMenuOpen, setMoodMenuOpen] = useState(false)
  useEffect(() => { moodMenuOpenRef.current = moodMenuOpen }, [moodMenuOpen])
  useEffect(() => { characterPopRef.current = !!characterPop }, [characterPop])
  const [moodBusy, setMoodBusy] = useState(false)

  // drop every cached chapter mood (lexicon-era or from a transient AI
  // failure) and re-classify — the current chapter re-runs immediately
  const reclassifyMoods = async () => {
    const section = currentSection
    const v = viewRef.current
    if (section == null || !v) return
    setMoodBusy(true)
    try {
      await reclassifyBookMoods(book.id)
      moods.invalidate()
      sceneContextRef.current = ''
      sceneRequestRef.current += 1
      setSceneMood(null)
      const doc = v.renderer?.getContents()?.[section]?.doc
      if (doc) maybeFetchMood(section, doc, true)
      if (doc) scheduleSceneMood(section)
    } catch (err) {
      console.warn('mood reclassify failed', err)
    } finally {
      setMoodBusy(false)
    }
  }
  // mute lasts exactly one chapter — the next chapter's mood resets it
  useEffect(() => { setMoodMuted(false) }, [sectionMood])
  const musicEnabled = settings.atmosphereOn && settings.atmosphereMusic && !moodMuted
  const ambient = useAmbientMusic(
    musicEnabled,
    atmosphereMood?.mood ?? null,
    settings.atmosphereVolume,
    tts.active && !tts.paused ? 0.25 : 1,
    atmosphereMood?.intensity ?? 0.5,
  )

  // the voice's speaking state drives both the particle dimming and (via the
  // duck bus inside useAmbientMusic) the music level — read through a ref so
  // the effects that live before the useTTS call can see it too
  useEffect(() => { ttsActiveRef.current = tts.active && !tts.paused }, [tts.active, tts.paused])

  // read-aloud takes the scroll position from auto-scroll (mutual exclusion,
  // same rule in toggleAutoScroll) — any TTS session folds the scroller away
  useEffect(() => {
    if (tts.active && autoOnRef.current) stopAutoScroll()
  }, [tts.active])

  // live intensity updates without rebuilding the fields (user strength ×
  // mood intensity × TTS dimming)
  useEffect(() => {
    for (const { fx } of fxDocsRef.current.values()) fx.setIntensity(fxStrength())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.atmosphereVisualStrength, atmosphereMood?.intensity, tts.active, tts.paused])

  // auto-exit RSVP when the spoken session ends naturally (latch so the
  // brief window between starting RSVP and the TTS session going active
  // doesn't close it immediately)
  const ttsWasActiveRef = useRef(false)
  // the Media Session handlers must read the LIVE paused state, not the
  // closure value from the render when the handlers were registered (a
  // stale closure makes the lock-screen play button a silent no-op)
  const ttsPausedRef = useRef(tts.paused)
  useEffect(() => { ttsPausedRef.current = tts.paused }, [tts.paused])
  // fresh live handles for the effect-bound keyboard handlers (their
  // closures are bound once; togglePause closes over `active` and would
  // silently no-op through a stale reference). NOTE: this is the SESSION
  // state (paused sessions included) — the pre-existing ttsActiveRef
  // above means "audibly playing" for the page dimming.
  const ttsSessionRef = useRef(tts.active)
  useEffect(() => { ttsSessionRef.current = tts.active }, [tts.active])
  const ttsToggleRef = useRef<() => void>(() => {})
  useEffect(() => { ttsToggleRef.current = tts.togglePause })
  useEffect(() => {
    if (tts.active) {
      ttsWasActiveRef.current = true
      return
    }
    if (ttsWasActiveRef.current && rsvpMode?.speakOn) setRsvpMode(null)
    ttsWasActiveRef.current = false
  }, [tts.active, rsvpMode])

  // Android lock-screen / notification media controls: show book + chapter,
  // expose play/pause + paragraph skip (Media Session API)
  useEffect(() => {
    const ms = 'mediaSession' in navigator ? navigator.mediaSession : null
    if (!ms) return
    if (!tts.active) {
      ms.playbackState = 'none'
      return
    }
    ms.metadata = new MediaMetadata({
      title: chapterLabelRef.current || book.title,
      artist: book.author || 'zreader',
      album: book.title,
    })
    ms.playbackState = tts.paused ? 'paused' : 'playing'
  }, [tts.active, tts.paused, book.title, book.author])

  useEffect(() => {
    const ms = 'mediaSession' in navigator ? navigator.mediaSession : null
    if (!ms) return
    ms.setActionHandler('play', () => { if (ttsPausedRef.current) tts.togglePause() })
    ms.setActionHandler('pause', () => { if (!ttsPausedRef.current) tts.togglePause() })
    ms.setActionHandler('previoustrack', () => tts.prevSentence())
    ms.setActionHandler('nexttrack', () => tts.nextSentence())
    return () => {
      ms.setActionHandler('play', null)
      ms.setActionHandler('pause', null)
      ms.setActionHandler('previoustrack', null)
      ms.setActionHandler('nexttrack', null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tts.togglePause, tts.prevSentence, tts.nextSentence])

  // focus mode: chrome hidden until the pointer nears an edge or an
  // hover-revealed chrome (Readest style): the top bar slides in when the
  // pointer touches the top edge, the footer/band at the bottom edge, and
  // they hide ~200ms after the pointer leaves. Gated on the Focus mode
  // setting (Settings → Layout): OFF keeps the chrome always visible.
  // Touch keeps its tap-toggle (menu action) regardless.
  const hoverBlockedRef = useRef(false)
  hoverBlockedRef.current = !!(sidebarTab || settingsOpen || helpOpen || markup || footnote
    || rsvpMode || paraMode || proofRulesOpen || dictPop || transPop || browse
    || mediaViewer)
  useEffect(() => {
    if (matchMedia('(pointer: coarse)').matches) return
    if (!settings.focusMode) {
      setMenuHidden(false)
      return
    }
    let hideTimer: number | null = null
    const onMove = (e: PointerEvent) => {
      if (hoverBlockedRef.current) return
      const nearEdge = e.clientY < 44 || e.clientY > window.innerHeight - 44
      if (nearEdge) {
        if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null }
        setMenuHidden(false)
      } else if (hideTimer === null) {
        hideTimer = window.setTimeout(() => {
          setMenuHidden(true)
          hideTimer = null
        }, 220)
      }
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      if (hideTimer !== null) clearTimeout(hideTimer)
    }
  }, [settings.focusMode])

  // ---- reading atmosphere: mood detection (sampled, cached server-side) ----
  const maybeFetchMood = (index: number, doc: Document, force = false) => {
    if (!settingsRef.current.atmosphereOn) return
    if (sectionIndexRef.current !== index) return
    // guard keyed by book too — a late response from the previous book must
    // not paint its mood onto the current chapter
    const key = `${book.id}:${index}`
    if (!force && moodSectionRef.current === key) return
    moodSectionRef.current = key
    const requestId = ++moodRequestRef.current
    const sample = sampleTextForMood(extractMoodText(doc))
    if (!sample) return
    void moodGetterRef.current(index, sample, chapterLabelRef.current || '').then(res => {
      const stillActive = (viewRef.current?.renderer?.getContents?.() ?? [])
        .some(c => c.index === index && c.doc === doc)
      if (requestId === moodRequestRef.current
        && moodSectionRef.current === key
        && sectionIndexRef.current === index
        && stillActive) {
        setSectionMood(res)
      }
    })
  }

  const maybeFetchSceneMood = (index: number, range: Range | null) => {
    if (!settingsRef.current.atmosphereOn || sectionIndexRef.current !== index || !range) return
    const doc = viewRef.current?.renderer?.getContents?.().find(c => c.index === index)?.doc
    if (!doc || range.startContainer.ownerDocument !== doc) return
    const text = extractSceneText(doc, range)
    if (text.length < 40) return
    const contextHash = moodContextHash(text)
    if (sceneContextRef.current === contextHash) return
    sceneContextRef.current = contextHash
    const requestId = ++sceneRequestRef.current
    void sceneMoodGetterRef.current(index, text, chapterLabelRef.current || '').then(res => {
      const stillActive = (viewRef.current?.renderer?.getContents?.() ?? [])
        .some(c => c.index === index && c.doc === doc)
      if (requestId === sceneRequestRef.current
        && sceneContextRef.current === contextHash
        && sectionIndexRef.current === index
        && stillActive) {
        setSceneMood(res)
      }
    })
  }

  const scheduleSceneMood = (index: number, range = visibleRangeRef.current) => {
    if (sceneTimerRef.current !== null) window.clearTimeout(sceneTimerRef.current)
    if (!settingsRef.current.atmosphereOn) return
    sceneTimerRef.current = window.setTimeout(() => {
      sceneTimerRef.current = null
      maybeFetchSceneMood(index, range)
    }, 900)
  }

  useEffect(() => {
    if (!settings.atmosphereOn) {
      moodSectionRef.current = ''
      moodRequestRef.current += 1
      sceneRequestRef.current += 1
      sceneContextRef.current = ''
      if (sceneTimerRef.current !== null) {
        window.clearTimeout(sceneTimerRef.current)
        sceneTimerRef.current = null
      }
      setSectionMood(null)
      setSceneMood(null)
      return
    }
    const index = sectionIndexRef.current
    const doc = index == null
      ? null
      : (viewRef.current?.renderer?.getContents?.().find(c => c.index === index)?.doc ?? null)
    if (index != null && doc) maybeFetchMood(index, doc)
  }, [settings.atmosphereOn, book.id])

  // ---- RSVP (silent mode: timer-driven word stream over section text) ----
  const rsvpStopTimer = () => {
    if (rsvpTimerRef.current !== null) {
      window.clearInterval(rsvpTimerRef.current)
      rsvpTimerRef.current = null
    }
  }
  const rsvpShowWord = (idx: number): boolean => {
    const w = rsvpWordsRef.current[idx]
    if (!w) return false
    setRsvpView({
      word: w.text,
      sentence: w.sentence,
      pos: { sentence: idx, total: rsvpWordsRef.current.length },
      label: chapterLabelRef.current || 'Book',
    })
    return true
  }
  const rsvpBuildSection = async (index: number): Promise<boolean> => {
    const doc = await loadSectionDoc(viewRef.current, index)
    if (!doc || !rsvpModeRef.current) return false
    const blocks = buildBlocks(doc, book.language ?? 'en')
    const words: { text: string; sentence: string }[] = []
    for (const b of blocks) {
      for (const s of b.sentences) {
        for (const w of s.text.split(/\s+/).filter(Boolean)) {
          words.push({ text: w, sentence: s.text })
        }
      }
    }
    if (!words.length) return false
    rsvpWordsRef.current = words
    rsvpSectionRef.current = index
    rsvpIdxRef.current = 0
    rsvpShowWord(0)
    return true
  }
  const rsvpStartTimer = () => {
    rsvpStopTimer()
    if (!rsvpModeRef.current) return
    const interval = Math.max(75, Math.round(60000 / settingsRef.current.rsvpWpm))
    rsvpTimerRef.current = window.setInterval(() => {
      if (!rsvpModeRef.current || rsvpPausedRef.current) return
      const next = rsvpIdxRef.current + 1
      if (next >= rsvpWordsRef.current.length) {
        void rsvpBuildSection(rsvpSectionRef.current + 1).then(ok => {
          if (!ok && rsvpModeRef.current) closeRsvp()
        })
        return
      }
      rsvpIdxRef.current = next
      rsvpShowWord(next)
    }, interval)
  }
  const closeRsvp = () => {
    rsvpStopTimer()
    if (rsvpModeRef.current?.speakOn) tts.stop()
    setRsvpMode(null)
    setRsvpPaused(false)
    rsvpPausedRef.current = false
  }
  const startRsvp = (start: 'current' | 'selection' | 'beginning') => {
    setRsvpStartOpen(false)
    setRsvpPaused(false)
    rsvpPausedRef.current = false
    // the handover below stops any running TTS session — that stop must not
    // trigger the tts.active effect's RSVP-close (the overlay would flash
    // open and instantly vanish, killing both the old session AND the RSVP)
    ttsWasActiveRef.current = false
    const speakOn = settingsRef.current.rsvpSpeak
    setRsvpMode({ speakOn })
    if (speakOn) {
      if (start === 'selection' && markupRef.current) {
        tts.startFromRange(markupRef.current.index, markupRef.current.range)
      } else if (start === 'beginning') {
        // startFromChapter stops any running session and speaks the section
        // from its first sentence — unlike tts.start(), which TOGGLES off
        void viewRef.current?.goTo(0).then(() => tts.startFromChapter(0))
      } else {
        tts.startFromChapter(sectionIndexRef.current ?? 0)
      }
    } else {
      // silent mode: make sure the book is not being read aloud underneath
      if (tts.active) tts.stop()
      const index = start === 'selection' && markupRef.current
        ? markupRef.current.index
        : start === 'beginning' ? 0
        : sectionIndexRef.current
      void rsvpBuildSection(index ?? 0).then(ok => {
        if (ok) rsvpStartTimer()
        else closeRsvp()
      })
    }
  }
  const rsvpStep = (delta: number) => {
    if (rsvpModeRef.current?.speakOn) {
      if (delta < 0) tts.prevSentence()
      else tts.nextSentence()
      return
    }
    const next = rsvpIdxRef.current + delta
    if (next < 0 || !rsvpWordsRef.current.length) return
    if (next < rsvpWordsRef.current.length) {
      rsvpIdxRef.current = next
      rsvpShowWord(next)
      return
    }
    void rsvpBuildSection(rsvpSectionRef.current + 1).then(ok => {
      if (ok) rsvpStartTimer()
      else closeRsvp()
    })
  }
  const rsvpSpeed = (delta: number) => {
    if (rsvpModeRef.current?.speakOn) {
      const rate = Math.min(200, Math.max(50, settingsRef.current.ttsRate + delta))
      onSettingsChange({ ttsRate: rate })
      return
    }
    const wpm = Math.min(800, Math.max(100, settingsRef.current.rsvpWpm + delta * 50))
    onSettingsChange({ rsvpWpm: wpm })
  }

  // ---- paragraph presentation mode ----
  const openParaMode = async () => {
    if (paraMode) {
      setParaMode(null)
      paraRef.current = null
      return
    }
    const index = sectionIndexRef.current ?? 0
    const doc = await loadSectionDoc(viewRef.current, index)
    if (!doc) return
    const blocks = buildBlocks(doc, book.language ?? 'en')
    if (!blocks.length) return
    let idx = 0
    const visible = visibleRangeRef.current
    if (visible) {
      const hit = blocks.findIndex(b => {
        try {
          return b.range.intersectsNode(visible.startContainer)
        } catch {
          return false
        }
      })
      if (hit >= 0) idx = hit
    }
    paraRef.current = { blocks, section: index, idx }
    setParaMode({ blocks, section: index, idx, label: chapterLabelRef.current || 'Book' })
  }
  const paraNav = (delta: number) => {
    const p = paraRef.current
    if (!p) return
    const idx = Math.min(p.blocks.length - 1, Math.max(0, p.idx + delta))
    if (idx === p.idx) return
    p.idx = idx
    setParaMode(m => (m ? { ...m, idx } : m))
    const view = viewRef.current
    if (view) {
      try {
        void view.renderer?.scrollToAnchor?.(p.blocks[idx]!.sentences[0]!.range)
      } catch { /* stale range */ }
    }
  }
  const paraPlay = () => {
    const p = paraRef.current
    if (!p) return
    if (tts.active) {
      tts.togglePause()
      return
    }
    const block = p.blocks[p.idx]
    if (block) tts.startFromRange(p.section, block.sentences[0]!.range)
  }

  // follow the spoken sentence: advance the overlay to the paragraph that
  // contains it (same section), or load the next section's paragraphs
  const paraFollowSentence = (sentence: Range, section: number) => {
    const p = paraRef.current
    if (!p) return
    if (section !== p.section) {
      void loadSectionDoc(viewRef.current, section).then(doc => {
        if (!doc || !paraRef.current) return
        const blocks = buildBlocks(doc, book.language ?? 'en')
        if (!blocks.length) return
        paraRef.current = { blocks, section, idx: 0 }
        setParaMode({ blocks, section, idx: 0, label: chapterLabelRef.current || 'Book' })
      })
      return
    }
    const hit = p.blocks.findIndex(b => {
      try {
        return b.range.compareBoundaryPoints(Range.START_TO_START, sentence) <= 0
          && b.range.compareBoundaryPoints(Range.END_TO_END, sentence) >= 0
      } catch {
        return false
      }
    })
    if (hit >= 0 && hit !== p.idx) {
      p.idx = hit
      setParaMode(m => (m ? { ...m, idx: hit } : m))
    }
  }

  // flattened TOC with resolved section indices for the TTS chapter picker
  const chapters = useMemo(() => {
    const v = viewRef.current
    if (!v) return []
    const flat: { label: string; index: number }[] = []
    const walk = (items: TOCItem[] | undefined) => {
      if (!items) return
      for (const it of items) {
        try {
          const r = v.resolveNavigation(it.href)
          if (r?.index != null) flat.push({ label: it.label, index: r.index })
        } catch { /* unparseable href */ }
        walk(it.subitems)
      }
    }
    walk(v.book?.toc as TOCItem[] | undefined)
    return flat
  }, [viewReady])

  // chapter start fractions for the sticky progress bar ticks (Readest
  // getChapterTickFractions equivalent — foliate reports section starts
  // book-relative, matching the reading percent). Section fractions only
  // change when the layout does (section/restyle/font change), NOT on every
  // page turn — recomputing them per percent change re-rendered the whole
  // reader on every page. Value-guarded setters make repeats free.
  const [ticks, setTicks] = useState<number[]>([])
  const [sectionFractions, setSectionFractions] = useState<number[]>([])
  const [layoutNonce, setLayoutNonce] = useState(0)
  useEffect(() => {
    const v = viewRef.current
    if (!v || !viewReady) {
      setTicks([])
      setSectionFractions([])
      return
    }
    try {
      const rawFractions = v.getSectionFractions()
      const fractions = rawFractions.map((value, index) => {
        const previous = index > 0 ? rawFractions[index - 1] : 0
        return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : safeReaderFraction(previous)
      })
      setSectionFractions(prev =>
        prev.length === fractions.length && prev.every((f, i) => f === fractions[i]) ? prev : fractions)
      setTicks(prev => {
        const next = chapters.map(c => fractions[c.index] ?? 0)
        return prev.length === next.length && prev.every((t, i) => t === next[i]) ? prev : next
      })
    } catch {
      setTicks([])
      setSectionFractions([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewReady, chapters, currentSection, layoutNonce])

  const highlightSelection = (color: HighlightColor | string) => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    const cfi = view.getCFI(m.index, m.range)
    const excerpt = m.range.toString().slice(0, 200)
    safeDeselect(view)
    setMarkup(null)
    void notebookRef.current.addAnnotation({ cfi, kind: 'highlight', color, excerpt })
  }

  const underlineSelection = () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    const cfi = view.getCFI(m.index, m.range)
    const excerpt = m.range.toString().slice(0, 200)
    safeDeselect(view)
    setMarkup(null)
    void notebookRef.current.addAnnotation({ cfi, kind: 'underline', excerpt })
  }

  const squigglySelection = () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    const cfi = view.getCFI(m.index, m.range)
    const excerpt = m.range.toString().slice(0, 200)
    safeDeselect(view)
    setMarkup(null)
    void notebookRef.current.addAnnotation({ cfi, kind: 'underline', style: 'squiggly', color: 'green', excerpt })
  }

  const noteSelection = async () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    const cfi = view.getCFI(m.index, m.range)
    const excerpt = m.range.toString().slice(0, 200)
    const { x, y } = m
    safeDeselect(view)
    setMarkup(null)
    const anno = await notebookRef.current.addAnnotation({
      cfi, kind: 'highlight', color: 'yellow', excerpt,
    })
    if (anno) setNotePop({ x, y, annotation: anno, startEditing: true })
  }

  const copySelection = () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    void navigator.clipboard.writeText(m.range.toString())
    safeDeselect(view)
    setMarkup(null)
  }

  const readSelection = () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    safeDeselect(view)
    setMarkup(null)
    tts.startFromRange(m.index, m.range)
  }

  const selectionLang = (): string => {
    const m = markupRef.current
    const docLang = m?.range.startContainer.ownerDocument?.documentElement?.lang
    return (docLang || book.language || 'en').split('-')[0].toLowerCase() || 'en'
  }

  const selectionBlockText = (): string => {
    const m = markupRef.current
    if (!m) return ''
    return paragraphForSelection(m.range, 1_500)
  }

  // reading context for the AI assistant: the current selection (falling back
  // to a live selection in the visible document) plus its block + chapter
  const getSelectionContext = (): AiChatContext | null => {
    const m = markupRef.current
    const doc = m?.range.startContainer.ownerDocument
    const live = (() => {
      const sel = doc?.getSelection()
      return sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null
    })()
    const range = m?.range ?? live
    if (!range || !range.toString().trim()) return null
    let totalSections: number | undefined
    try {
      const fractions = viewRef.current?.getSectionFractions()
      totalSections = fractions?.length || sectionFractions.length || undefined
    } catch {
      totalSections = sectionFractions.length || undefined
    }
    return buildSelectionContext(range, {
      bookId: book.id,
      chapter: chapterLabelRef.current || undefined,
      sectionIndex: currentSection ?? undefined,
      totalSections,
      progressFraction: percentRef.current ?? undefined,
      sectionFraction: sectionFractionRef.current ?? undefined,
    })
  }


  // always-available reading position context for the AI chat — the
  // assistant knows where the reader is even without a selection
  const getReaderContext = (): AiChatContext => {
    let totalSections: number | undefined
    try {
      const fractions = viewRef.current?.getSectionFractions()
      totalSections = fractions?.length || sectionFractions.length || undefined
    } catch {
      totalSections = sectionFractions.length || undefined
    }
    const visibleText = normalizeContextText(visibleRangeRef.current?.toString() ?? '').slice(0, 3_000)
    return {
      version: 1,
      bookId: book.id,
      source: 'reader',
      ...(chapterLabelRef.current ? { chapter: chapterLabelRef.current } : {}),
      ...(currentSection != null ? { sectionIndex: currentSection } : {}),
      ...(totalSections != null ? { totalSections } : {}),
      ...(percentRef.current != null ? { progressFraction: percentRef.current } : {}),
      ...(sectionFractionRef.current != null ? { sectionFraction: sectionFractionRef.current } : {}),
      ...(visibleText ? { visibleText } : {}),
    }
  }

  // walk the whole book (any format foliate renders) and push section texts
  // to the server index so the AI chat's tools can search and read it
  const indexBookForAI = async (onProgress?: (done: number, total: number) => void): Promise<void> => {
    const view = viewRef.current
    const sections = view?.book?.sections as { createDocument?: () => Promise<Document> }[] | undefined
    if (!view || !sections?.length) throw new Error('The book content is not ready yet.')
    const batch: { index: number; label?: string; text: string }[] = []
    for (let i = 0; i < sections.length; i++) {
      try {
        const createDocument = sections[i]?.createDocument
        if (typeof createDocument === 'function') {
          const doc = await createDocument.call(sections[i])
          const text = extractSectionText(doc)
          if (text) {
            batch.push({
              index: i,
              label: chapters.find(chapter => chapter.index === i)?.label ?? `Section ${i + 1}`,
              text,
            })
          }
        }
      } catch {
        // a damaged section must not block indexing the rest
      }
      onProgress?.(i + 1, sections.length)
    }
    if (!batch.length) throw new Error('No readable text was found in this book.')
    await indexBookSections(book.id, batch)
  }

  // prepare the index only when missing or stale — reused by chat and characters
  const aiIndexPromiseRef = useRef<Promise<void> | null>(null)
  const ensureBookIndex = useCallback(async (onProgress?: (done: number, total: number) => void): Promise<void> => {
    if (aiIndexPromiseRef.current) return aiIndexPromiseRef.current
    const work = (async () => {
      const status = await getBookIndexStatus(book.id)
      if (status.indexed && status.formatVersion === AI_INDEX_FORMAT_VERSION) return
      await indexBookForAI(onProgress)
    })()
    aiIndexPromiseRef.current = work
    try {
      await work
    } finally {
      if (aiIndexPromiseRef.current === work) aiIndexPromiseRef.current = null
    }
  }, [book.id])

  // auto-rebuild stale indexes in background when a book is opened — ensures
  // pre-existing books on any server are fixed without opening the AI panel
  useEffect(() => {
    if (!viewReady || currentSection == null) return
    void ensureBookIndex().catch(() => {})
  }, [viewReady, currentSection, ensureBookIndex])

  // theatre mode controller (dialogue maps + voice casting + prefetch-ahead
  // of the next chapter while the current one plays); exposed to the useTTS
  // call site through theatreRef above
  const theatre = useTheatre(book.id, currentSection, ensureBookIndex, book.language ?? null)
  useEffect(() => { theatreRef.current = theatre }, [theatre])
  // THE separation guarantee: any theatre voice-setup change (toggle on/off,
  // narrator, cast voices) flushes the TTS pipeline — with theatre off the
  // very next audio is the normal single default voice, never stale
  // character audio
  useEffect(() => {
    if (theatre.revision > 0 && tts.active) tts.flush()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theatre.revision])

  // background character extraction — persists even when CharactersPanel is closed
  const [bgCharState, setBgCharState] = useState<{
    working: boolean
    status: string | null
    quotaHit: boolean
    diagnostic: CharacterExtractionDiagnostic | null
    /** live progress, so the panel can show a bar instead of a bare count */
    jobId: string | null
    percent: number | null
    done: number
    total: number
    chapter: string | null
    characters: number
    /** set while the job is deliberately waiting (provider rate limits) */
    pacing: { waitMs: number; reason: string } | null
    paused: boolean
  }>({
    working: false, status: null, quotaHit: false, diagnostic: null,
    jobId: null, percent: null, done: 0, total: 0, chapter: null, characters: 0, pacing: null, paused: false,
  })
  const bgCharWorkingRef = useRef(false)
  const bgCharTargetRef = useRef<{ bookId: string; allowSpoilers: boolean; currentSection: number } | null>(null)
  // unmount liveness for the extraction poll loop, and the handle that stops
  // its stream when the reader leaves the book
  const readerAliveRef = useRef(true)
  const bgCharAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => {
    readerAliveRef.current = false
    bgCharAbortRef.current?.abort()
  }, [])
  // the control callback needs the live job id without re-creating itself
  const bgCharStateRef = useRef(bgCharState)
  useEffect(() => { bgCharStateRef.current = bgCharState }, [bgCharState])
  /** Pause keeps the job alive and resumable; stop end it, keeping the chapters
   *  already extracted. Both are the reader's call, never automatic. */
  const controlBgCharacterExtraction = useCallback(async (action: 'pause' | 'resume' | 'stop') => {
    const id = bgCharStateRef.current.jobId
    if (!id) return
    try {
      const { job } = await controlCharacterExtractionJob(id, action)
      setBgCharState(s => ({
        ...s,
        status: job.statusText,
        paused: action === 'pause',
        working: job.status === 'queued' || job.status === 'running',
      }))
      if (action === 'stop') refreshCast()
    } catch {
      setBgCharState(s => ({ ...s, status: 'Could not reach the extraction job.' }))
    }
  }, [refreshCast])

  const runBgCharacterExtraction = useCallback(async (allowSpoilers: boolean, currentSec: number) => {
    if (bgCharWorkingRef.current) {
      bgCharTargetRef.current = { bookId: book.id, allowSpoilers, currentSection: currentSec }
      return
    }
    bgCharAutoPausedRef.current = false
    bgCharTargetRef.current = null
    bgCharWorkingRef.current = true
    setBgCharState({
      working: true, status: 'Preparing the book…', quotaHit: false, diagnostic: null,
      jobId: null, percent: null, done: 0, total: 0, chapter: null, characters: 0, pacing: null, paused: false,
    })
    try {
      await ensureBookIndex()
      const started = await startBookCharacterExtractionJob(book.id, currentSec, allowSpoilers, allowSpoilers ? 'walk' : 'section')
      let job: CharacterExtractionJob = started.job
      const applyJob = (next: CharacterExtractionJob) => {
        job = next
        setBgCharState(s => ({
          ...s,
          status: next.statusText,
          jobId: next.id,
          percent: next.percent,
          done: next.done,
          total: next.total,
          chapter: next.currentChapter ?? s.chapter,
          characters: next.characters,
          // the server owns the pause state; the keep-alive progress events
          // used to clobber it back to false, which made Resume unreachable
          paused: next.paused ?? false,
        }))
      }
      applyJob(job)
      // live first: characters appear as each chapter is read. When the stream
      // ends before the job does (proxy idle-close, network blip), polling
      // takes over — tolerantly, so one failed poll is not a "failure".
      const controller = new AbortController()
      bgCharAbortRef.current = controller
      try {
        await streamCharacterExtractionJob(job.id, {
          signal: controller.signal,
          onEvent: event => {
            if (event.type === 'progress' || event.type === 'snapshot') applyJob(event.job)
            else if (event.type === 'done') applyJob(event.job)
            else if (event.type === 'error') applyJob(event.job)
            else if (event.type === 'pacing') {
              setBgCharState(s => ({ ...s, pacing: { waitMs: event.waitMs, reason: event.reason } }))
            } else if (event.type === 'characters') {
              // the cast list grows one chapter at a time instead of all at once
              setBgCharState(s => ({ ...s, pacing: null, chapter: event.chapter ?? s.chapter }))
              void refreshCast()
            }
          },
        })
      } catch {
        // the stream is only a view — the job itself runs server-side, so a
        // dropped stream means "poll", never "failed"
      }
      let pollFailures = 0
      while (job.status === 'queued' || job.status === 'running') {
        if (!readerAliveRef.current) return
        await new Promise(resolve => window.setTimeout(resolve, pollFailures ? 2_000 : 800))
        try {
          applyJob((await getBookCharacterExtractionJob(job.id)).job)
          pollFailures = 0
        } catch {
          pollFailures++
          if (pollFailures >= 10) {
            throw new Error('Lost contact with the extraction job — it may still be running on the server.')
          }
        }
      }
      // the reader pressed Stop: the job ends "completed" with no result —
      // that is a decision, not a failure, and must never read as one
      if (job.status === 'completed' && !job.result && /^stopped/i.test(job.statusText)) {
        setBgCharState(s => ({
          ...s,
          working: false,
          status: job.statusText,
          pacing: null,
          diagnostic: null,
          quotaHit: false,
        }))
        return
      }
      const result = job.result
      if (!result) throw new Error(job.error || 'Character extraction job ended without a result.')
      const diagnostic = result.diagnostic
      if (job.status === 'failed' || result.quotaExhausted || diagnostic) {
        const persisted = autoPausePersists(diagnostic?.code) || result.quotaExhausted
        // an unparseable response backs off for the rest of the session too —
        // re-firing it on every section turn was silent quota burn
        if (diagnostic) bgCharAutoPausedRef.current = true
        if (result.quotaExhausted) bgCharAutoPausedRef.current = true
        if (persisted) setCastPaused(book.id, true)
        setBgCharState(s => ({
          ...s,
          working: false,
          status: diagnostic?.title ?? job.statusText,
          quotaHit: result.quotaExhausted || diagnostic?.code === 'quota',
          diagnostic,
          pacing: null,
        }))
      } else {
        // the provider answered — drop any recorded back-off so a book whose
        // key/model was repaired picks background extraction back up
        setCastPaused(book.id, false)
        if (job.done > 0) {
          const where = result.scope === 'section' && result.section != null
            ? `Found characters in ${chapterLabelFor(result.section)}`
            : `Found characters through ${chapterLabelFor(result.throughSection)}`
          setBgCharState(s => ({
            ...s,
            working: false,
            status: `${where}${job.failed ? ` · ${job.failed} failed` : ''}`,
            quotaHit: false,
            diagnostic: null,
            pacing: null,
          }))
        } else {
          setBgCharState(s => ({ ...s, working: false }))
        }
      }
      refreshCast()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Character extraction request failed.'
      const quotaFailure = /quota|insufficient.*credit/i.test(msg)
      bgCharAutoPausedRef.current = true
      // a dropped connection is not the provider refusing us — don't strand
      // the book for the rest of the session over a blip
      if (quotaFailure) setCastPaused(book.id, true)
      const diagnostic: CharacterExtractionDiagnostic = quotaFailure
        ? { code: 'quota', title: 'AI quota or credits exhausted', message: 'The provider could not accept the character extraction request because quota or credits are exhausted.' }
        : { code: 'network', title: 'Character extraction request failed', message: 'The app could not complete the request to the AI server.', detail: msg }
      setBgCharState(s => ({ ...s, working: false, status: diagnostic.title, quotaHit: quotaFailure, diagnostic, pacing: null }))
    } finally {
      bgCharWorkingRef.current = false
      setBgCharState(s => ({ ...s, working: false }))
      const next = bgCharTargetRef.current as unknown as {
        bookId: string
        allowSpoilers: boolean
        currentSection: number
      } | null
      bgCharTargetRef.current = null
      if (next?.bookId === book.id) {
        queueMicrotask(() => {
          void bgCharacterRunnerRef.current(next.allowSpoilers, next.currentSection)
        })
      }
    }
  }, [book.id, ensureBookIndex, refreshCast])
  bgCharacterRunnerRef.current = runBgCharacterExtraction

  const chapterLabelFor = (sectionIndex: number): string =>
    chapters.find(chapter => chapter.index === sectionIndex)?.label ?? `Section ${sectionIndex + 1}`

  const jumpToSection = (sectionIndex: number) => {
    const view = viewRef.current
    if (!view) return
    closeFloatingMenus()
    navCfiRef.current = ''
    safeNav(async () => { await view.goTo(sectionIndex) })
  }

  const [citeReturn, setCiteReturn] = useState<{ cfi: string | null; section: number | null; label: string } | null>(null)
  const handleCiteJump = useCallback((targetSection: number) => {
    const curSec = sectionIndexRef.current
    const curCfi = lastCfi.current
    const curLabel = chapterLabelRef.current || (curSec != null ? `Section ${curSec + 1}` : 'Current position')
    if (curSec != null || curCfi) setCiteReturn({ cfi: curCfi, section: curSec, label: curLabel })
    jumpToSection(targetSection)
  }, [])
  const jumpToPresent = useCallback(() => {
    const ret = citeReturn
    if (!ret) return
    setCiteReturn(null)
    if (ret.cfi) {
      const view = viewRef.current
      if (view) void view.goTo(ret.cfi).catch(() => {
        if (ret.section != null) jumpToSection(ret.section)
      })
    } else if (ret.section != null) {
      jumpToSection(ret.section)
    }
  }, [citeReturn])

  const askAboutCharacter = (character: BookCharacter) => {
    closeFloatingMenus()
    setReaderPanel(null)
    setInitialAiContext({
      version: 1,
      bookId: book.id,
      source: 'selection',
      selection: character.name,
      ...(chapterLabelRef.current ? { chapter: chapterLabelRef.current } : {}),
      ...(currentSection != null ? { sectionIndex: currentSection } : {}),
      ...(sectionFractions.length ? { totalSections: sectionFractions.length } : {}),
      ...(percentRef.current != null ? { progressFraction: percentRef.current } : {}),
    })
    setSidebarTab('assistant')
  }

  const askAi = () => {
    // capture the context before the cleanup clears the selection
    const ctx = getSelectionContext()
    closeFloatingMenus()
    setInitialAiContext(ctx)
    setReaderPanel(null)
    setSettingsOpen(false)
    setSidebarTab('assistant')
  }

  const proofreadSelection = () => {
    const m = markupRef.current
    if (!m) return
    const text = m.range.toString().trim().slice(0, 200)
    const { x, y } = m
    closeFloatingMenus()
    setProofPop({ x, y, text })
  }

  const saveProofreadRule = async (input: {
    pattern: string
    replacement: string
    caseSensitive: boolean
    wholeWord: boolean
    isRegex: boolean
    scope: 'book' | 'all'
  }) => {
    setProofSaving(true)
    const rule = await proofread.addRule({
      ...input,
      bookId: input.scope === 'all' ? null : book.id,
    })
    setProofSaving(false)
    if (rule) setProofPop(null)
  }

  /** one AI lookup — re-runnable, so a failed popup can Retry the exact same
   *  request instead of making the reader re-select the word */
  const runAiLookup = async (args: { text: string; paragraph: string; word: string; lang: string; x: number; y: number }) => {
    const seq = ++lookupSeqRef.current
    const { text, paragraph, word, lang, x, y } = args
    setDictPop({
      x, y, word, lang, mode: 'ai',
      entries: [], aiResult: null, aiError: null, aiErrorInfo: null,
      aiReq: args,
      loading: true, error: null, needsConfig: false,
    })
    try {
      const res = await aiLookup(text, paragraph, lang, {
        bookId: book.id,
        currentSection: currentSection ?? 0,
        allowSpoilers: allowSpoilersRef.current,
      })
      if (seq !== lookupSeqRef.current) return
      setDictPop(prev => prev && prev.word === word
        ? { ...prev, aiResult: res, loading: false }
        : prev)
    } catch (err) {
      console.warn('AI lookup failed', err)
      // the server's structured report — kind, retryable, the retry window and
      // the provider's own words — used to be flattened into a substring guess
      const info = parseAiError(err, 'AI lookup failed — check your connection and provider settings.')
      if (seq !== lookupSeqRef.current) return
      setDictPop(prev => prev && prev.word === word
        ? {
            ...prev,
            loading: false,
            needsConfig: info.kind === 'config',
            aiError: info.kind === 'config' ? null : info.message,
            aiErrorInfo: info.kind === 'config' ? null : info,
          }
        : prev)
    }
  }

  const lookupSelection = async () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    const raw = m.range.toString().trim()
    const word = raw
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      .split(/[\s,;:!?()"“”'‘’]+/)[0]
      ?.slice(0, 40) ?? ''
    const lang = selectionLang()
    const paragraph = selectionBlockText()
    const mode = settings.lookupMode
    safeDeselect(view)
    setMarkup(null)
    if (!word) return

    // a tracked character name resolves to a "who is this?" card first —
    // the dictionary only sees words the cast tracker does not know
    const wordNorm = normalizeWordForCast(word)
    if (wordNorm) {
      const hit = castRef.current.find(c => {
        const nameNorm = normalizeWordForCast(c.name)
        const aliasNorms = c.aliases.map(normalizeWordForCast)
        return nameNorm === wordNorm || nameNorm.split(' ').includes(wordNorm)
          || aliasNorms.some(a => a === wordNorm || a.split(' ').includes(wordNorm))
      })
      if (hit) {
        setCharacterPop({ x: m.x, y: m.y, character: hit })
        return
      }
    }

    if (mode === 'ai') {
      void runAiLookup({ text: raw.slice(0, 300) || word, paragraph: paragraph || raw, word, lang, x: m.x, y: m.y })
      return
    }

    setDictPop({
      x: m.x, y: m.y, word, lang, mode,
      entries: [], aiResult: null, aiError: null, aiErrorInfo: null, aiReq: null,
      loading: true, error: null, needsConfig: false,
    })
    try {
      const res = await lookupWord(lang, word)
      setDictPop(prev => prev && prev.word === word
        ? { ...prev, entries: res.entries, loading: false }
        : prev)
    } catch (err) {
      console.warn('Dictionary lookup failed', err)
      setDictPop(prev => prev && prev.word === word
        ? { ...prev, loading: false, error: 'Lookup failed — check your connection.' }
        : prev)
    }
  }

  const translateSelection = () => {
    const m = markupRef.current
    const view = viewRef.current
    if (!m || !view) return
    const text = m.range.toString().trim().slice(0, 450)
    const from = selectionLang()
    safeDeselect(view)
    setMarkup(null)
    if (!text) return
    setTransPop({ x: m.x, y: m.y, text, from, bookId: book.id })
  }

  const startBrowse = (cfis: string[], startCfi: string) => {
    const index = Math.max(0, cfis.indexOf(startCfi))
    setBrowse({ cfis, index })
    const v = viewRef.current
    if (!v) return
    navCfiRef.current = ''
    navWithRetry(v, cfis[index] ?? startCfi)
  }

  // open the highlight popup at an annotation's position (shared by the
  // show-annotation event, browse steps and notebook jumps)
  const browseStep = (delta: number) => {
    const b = browseRef.current
    const v = viewRef.current
    if (!b || !v || !b.cfis.length) return
    const next = (b.index + delta + b.cfis.length) % b.cfis.length
    setBrowse({ ...b, index: next })
    // browse moves open NO popup — block stale annotation events instead
    navCfiRef.current = ''
    navWithRetry(v, b.cfis[next]!)
  }

  const deleteNote = () => {
    if (!notePop) return
    void notebookRef.current.removeAnnotation(notePop.annotation.id)
    setNotePop(null)
  }

  /** stretch the live selection from the anchored end to a caret */
  const extendSelection = (s: HandleDrag, caret: { node: Node; offset: number } | null): boolean => {
    if (!caret) return false
    const sel = s.doc.getSelection()
    if (!sel) return false
    try {
      sel.setBaseAndExtent(s.fixedNode, s.fixedOffset, caret.node, caret.offset)
      return true
    } catch {
      return false
    }
  }

  const cancelTurn = () => {
    const t = turnRef.current
    if (t?.timer != null) window.clearTimeout(t.timer)
    turnRef.current = null
  }

  const queueTurn = (dir: 1 | -1, delay: number) => {
    cancelTurn()
    const timer = window.setTimeout(() => {
      turnRef.current = { dir, timer: null }
      void runTurn(dir)
    }, delay)
    turnRef.current = { dir, timer }
  }

  /* Edge-triggered page turns while a grip is dragged. Holding the grip in
     the flip band at the page's forward/backward edge turns a page, and
     keeps turning on a cadence while it stays there. A turn parks the
     dragged endpoint on the first word of the newly revealed page, so the
     highlight keeps stretching page by page; dragging back walks it the
     other way, back through the previous pages. */
  const runTurn = async (dir: 1 | -1) => {
    const s = handleDragRef.current
    const view = viewRef.current
    if (!s || !view) {
      turnRef.current = null
      return
    }
    const before = sliceGeo(s.frame, s.host)
    if (!before || !inTurnZone(before, s.pointer.x, s.pointer.y, dir)
      || (dir === 1 ? !before.canForward : !before.canBack)) {
      turnRef.current = null
      return
    }
    const holdFrom = { ...s.pointer }
    turnRef.current = { dir, timer: null }
    try {
      await (dir === 1 ? view.next() : view.prev())
    } catch { /* the paginator drops turns while one is in flight */ }
    if (handleDragRef.current !== s) {
      turnRef.current = null
      return
    }
    // let the turn settle before measuring the revealed slice
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (handleDragRef.current !== s) {
      turnRef.current = null
      return
    }
    if (!s.doc.defaultView) {
      // the turn crossed into another section and tore this one down — the
      // drag has no anchor left to extend
      cancelHandleDrag()
      return
    }
    const g = sliceGeo(s.frame, s.host)
    if (g) {
      if (g.horizontal) {
        const caret = sliceStartCaret(g, s.doc)
        if (caret && extendSelection(s, caret)) {
          s.holdAt = holdFrom
          const p = caretPoint(s.doc, s.frame, caret.node, caret.offset)
          if (p) setDragPoint(p)
        }
      } else {
        // scrolled flow: keep the endpoint under the pointer as the view scrolls
        extendSelection(s, caretInDoc(s.doc,
          Math.min(Math.max(s.pointer.x, g.visLeft), g.visRight) - g.frame.left,
          Math.min(Math.max(s.pointer.y, g.visTop), g.visBottom) - g.frame.top))
      }
    }
    turnRef.current = null
    const after = sliceGeo(s.frame, s.host)
    if (after && inTurnZone(after, s.pointer.x, s.pointer.y, dir)
      && (dir === 1 ? after.canForward : after.canBack)) {
      queueTurn(dir, TURN_REPEAT_MS)
    }
  }

  const cancelHandleDrag = () => {
    const s = handleDragRef.current
    handleDragRef.current = null
    cancelTurn()
    setDraggingHandle(null)
    setDragPoint(null)
    if (s && viewRef.current) safeDeselect(viewRef.current)
  }

  /* Grips at the two corners of an open highlight. The book lives in an
     iframe, so the drag tracks on the grip itself (pointer capture) — window
     listeners never see the moves once the pointer is over the section.
     The opposite corner stays anchored and every move re-spans the native
     selection from it to the caret under the pointer, so the user sees the
     new range before releasing. */
  const beginHandleDrag = (side: 'start' | 'end') => (e: React.PointerEvent<HTMLSpanElement>) => {
    if (handleDragRef.current) return
    const view = viewRef.current
    const anno = notePop?.annotation
    if (!view || !anno) return
    let res: { index: number; anchor: (doc: Document) => Range } | null = null
    try {
      res = view.resolveCFI(anno.cfi)
    } catch {
      return
    }
    const info = view.renderer?.getContents().find(c => c.index === res.index)
    const doc = info?.doc
    const frame = doc?.defaultView?.frameElement as HTMLElement | null
    if (!doc || !frame || !res.anchor) return
    let range: Range
    try {
      range = res.anchor(doc)
    } catch {
      return
    }
    e.preventDefault()
    e.stopPropagation()
    // capture so the iframe cannot swallow the drag
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* no capture support */ }
    handleDragRef.current = {
      annotation: anno,
      side,
      doc,
      index: res.index,
      frame,
      host: view,
      fixedNode: side === 'start' ? range.endContainer : range.startContainer,
      fixedOffset: side === 'start' ? range.endOffset : range.startOffset,
      pointer: { x: e.clientX, y: e.clientY },
      origin: { x: e.clientX, y: e.clientY },
      holdAt: null,
    }
    setDraggingHandle(side)
    setDragPoint({ x: e.clientX, y: e.clientY })
    try { doc.getSelection()?.removeAllRanges() } catch { /* torn-down section */ }
  }

  const moveHandleDrag = (e: React.PointerEvent<HTMLSpanElement>) => {
    const s = handleDragRef.current
    if (!s) return
    e.preventDefault()
    const g = sliceGeo(s.frame, s.host)
    // after an edge turn the endpoint stays parked at the page start until
    // the pointer genuinely moves again
    const held = s.holdAt != null
      && Math.abs(e.clientX - s.holdAt.x) < TURN_HOLD_SLOP
      && Math.abs(e.clientY - s.holdAt.y) < TURN_HOLD_SLOP
    if (!held) s.holdAt = null
    s.pointer = { x: e.clientX, y: e.clientY }
    if (g && !held) {
      setDragPoint({ x: e.clientX, y: e.clientY })
      // the caret must land on visible text: map into the visible slice, so
      // pointers over the margins/chrome still resolve to the nearest caret
      extendSelection(s, caretInDoc(s.doc,
        Math.min(Math.max(e.clientX, g.visLeft), g.visRight) - g.frame.left,
        Math.min(Math.max(e.clientY, g.visTop), g.visBottom) - g.frame.top))
    }
    if (!g) return
    // a grip that was grabbed inside the band and merely held still must not
    // flip pages — the drag has to actually move first
    const dir = turnDirection(g, e.clientX, e.clientY,
      Math.hypot(e.clientX - s.origin.x, e.clientY - s.origin.y) > 10)
    if (dir !== 0) {
      if (turnRef.current?.dir !== dir) queueTurn(dir, TURN_DWELL_MS)
    } else {
      cancelTurn()
    }
  }

  const endHandleDrag = (e: React.PointerEvent<HTMLSpanElement>) => {
    const s = handleDragRef.current
    if (!s) return
    handleDragRef.current = null
    cancelTurn()
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* never captured */ }
    setDraggingHandle(null)
    setDragPoint(null)
    const view = viewRef.current
    // a torn-down section (its iframe gone) has no commit path left
    const sel = s.doc.defaultView ? s.doc.getSelection() : null
    const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null
    if (!view || !range || range.collapsed) {
      // a tap on the grip: keep the original highlight untouched
      if (view) safeDeselect(view)
      return
    }
    const cfi = view.getCFI(s.index, range)
    const excerpt = range.toString().trim().slice(0, 200)
    const fr = s.frame.getBoundingClientRect()
    const rect = range.getBoundingClientRect()
    safeDeselect(view)
    // keep the editor open, re-anchored under the resized highlight
    setNotePop({
      x: fr.left + rect.left + rect.width / 2,
      y: fr.top + rect.bottom + 10,
      aboveY: fr.top + rect.top,
      annotation: { ...s.annotation, cfi, excerpt },
    })
    void notebookRef.current.updateAnnotation(s.annotation.id, { cfi, excerpt })
  }

  // foliate's paginator SILENTLY drops goTo while #locked (a page turn or
  // section load is in flight) — showAnnotation then rejects with a
  // TypeError and the old code mistook that for a broken CFI, ran the heal
  // path, and the navigation never happened. Retry the navigation until the
  // target section is actually loaded; only pre-validation failures (cfi
  // genuinely unparseable) go to the heal path.
  const navToAnnotation = (a: Annotation, cfi: string, attempt = 0): void => {
    const view = viewRef.current
    if (!view) return
    const targetIndex = (() => {
      try { return view.resolveNavigation(cfi)?.index } catch { return undefined }
    })()
    void view.showAnnotation({ type: a.kind, value: cfi }).then(() => {
      const arrived = view.renderer?.getContents()
        .some(c => c.index === targetIndex && c.doc)
      if (arrived) return
      if (attempt < 8) window.setTimeout(() => navToAnnotation(a, cfi, attempt + 1), 120)
    }).catch(() => {
      if (attempt < 8) window.setTimeout(() => navToAnnotation(a, cfi, attempt + 1), 120)
    })
  }

  const navWithRetry = (view: FolViewElement, cfi: string, attempt = 0): void => {
    const targetIndex = (() => {
      try { return view.resolveNavigation(cfi)?.index } catch { return undefined }
    })()
    safeNav(async () => {
      await view.goTo(cfi)
      const arrived = view.renderer?.getContents()
        .some(c => c.index === targetIndex && c.doc)
      if (!arrived && attempt < 8) {
        window.setTimeout(() => navWithRetry(view, cfi, attempt + 1), 120)
      }
    })
  }

  const openAnnotation = (a: Annotation) => {
    const view = viewRef.current
    if (!view) return
    let cfi: string
    try {
      view.resolveNavigation(a.cfi) // throws only when the cfi is unparseable
      cfi = a.cfi
    } catch {
      // genuinely broken CFI (annotation imported from a different edition)
      // — re-anchor by text search, then jump again
      void healAnnotation(view, a).then(() => {
        const healed = notebookRef.current.annotations.find(x => x.id === a.id)
        if (healed && healed.cfi !== a.cfi) {
          navCfiRef.current = healed.cfi
          navToAnnotation(a, healed.cfi)
        }
      })
      return
    }
    navCfiRef.current = cfi
    navToAnnotation(a, cfi)
  }

  const openBookmark = (cfi: string) => {
    const view = viewRef.current
    if (!view) return
    navCfiRef.current = ''
    navWithRetry(view, cfi)
  }

  // Android back: close any open reader overlay before leaving the book
  useEffect(() => {
    return pushBackHandler(() => {
      if (mediaViewer) { closeMedia(); return true }
      if (quoteText) { setQuoteText(null); return true }
      if (markup) {
        setMarkup(null)
        if (viewRef.current) safeDeselect(viewRef.current)
        return true
      }
      if (notePop) {
        setNotePop(null)
        if (viewRef.current) safeDeselect(viewRef.current)
        return true
      }
      if (handleDragRef.current) { cancelHandleDrag(); return true }
      if (footnote) { setFootnote(null); return true }
      if (characterPop) { setCharacterPop(null); return true }
      if (dictPop) { setDictPop(null); return true }
      if (transPop) { setTransPop(null); return true }
      if (proofPop) { setProofPop(null); return true }
      if (rsvpStartOpen) { setRsvpStartOpen(false); return true }
      if (rsvpMode) { setRsvpMode(null); return true }
      if (paraMode) { setParaMode(null); return true }
      if (proofRulesOpen) { setProofRulesOpen(false); return true }
      if (helpOpen) { setHelpOpen(false); return true }
      if (moodMenuOpen) { setMoodMenuOpen(false); return true }
      if (readerPanel) { setReaderPanel(null); return true }
      if (sidebarTab) { setSidebarTab(null); return true }
      if (settingsOpen) { setSettingsOpen(false); return true }
      return false
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteText, markup, notePop, footnote, dictPop, transPop, proofPop, rsvpStartOpen,
    rsvpMode, paraMode, proofRulesOpen, helpOpen, moodMenuOpen, readerPanel, sidebarTab, settingsOpen,
    mediaViewer])

  const pageTotal = locTotal != null && locTotal > 0 ? locTotal : book.page_count ?? 0
  useEffect(() => { pageTotalRef.current = pageTotal }, [pageTotal])
  const chapterRange = useMemo(() => {
    if (currentSection == null || sectionFractions.length < 2) return null
    let start = 0
    // exclusive end: the index of the section that STARTS the next chapter.
    // The final chapter has no next chapter, so its end is the end of the
    // book — length - 1 stopped one section short, dropping the last
    // chapter's own final section from its page/ETA figures.
    let end = sectionFractions.length
    for (const chapter of chapters) {
      if (chapter.index <= currentSection) start = chapter.index
      else if (chapter.index > currentSection) {
        end = chapter.index
        break
      }
    }
    return start < end ? { start, end } : null
  }, [chapters, currentSection, sectionFractions])
  const progressInfo = useMemo(
    () => getReadingProgress(percent, pageTotal, currentSection, sectionFractions, chapterRange),
    [percent, pageTotal, currentSection, sectionFractions, chapterRange],
  )
  /* the finish line — foliate's renderer.atEnd ("no next section, and this
     is the last page of it") is the ground truth: the relocate fraction sits
     ~10% short on the last page of a 2-up layout, so a fraction-based test
     never sees the end. The 1.5s delay keeps a book that OPENS at the end
     from flashing the moment before the reader settles. A completed book is
     exempt entirely: re-reading it must never re-fire. */
  const atEnd = rendererAtEnd || percent >= 0.999
  useEffect(() => {
    if (!atEnd || completionAskedRef.current || book.status === 'completed') return
    completionAskedRef.current = true
    const t = window.setTimeout(() => {
      void completeBook(book.id)
        .then(info => { if (info.firstCompletion) setCompletion(info) })
        .catch(() => { /* offline / server down — the moment is not worth a retry loop */ })
    }, 1500)
    return () => window.clearTimeout(t)
  }, [atEnd, book.id, book.status])
  const markBookCompleted = () => {
    setCompletion(null)
    void updateBook(book.id, { status: 'completed' }).catch(() => {})
  }
  const restartBook = () => {
    setCompletion(null)
    if (viewRef.current) safeNav(() => viewRef.current!.goToFraction(0))
  }
  const startNextInSeries = () => {
    const nextId = completion?.nextInSeries?.id
    if (!nextId || !onOpenBook) return
    setCompletion(null)
    void getBook(nextId).then(onOpenBook).catch(() => setCompletion(null))
  }
  const minutesPerPage = useMemo(() => {
    // default until the server has measured this reader's pace
    if (paceSeconds == null || !progressInfo.bookPages) return DEFAULT_MINUTES_PER_PAGE
    return paceSeconds / 60 / progressInfo.bookPages
  }, [paceSeconds, progressInfo.bookPages])
  const minutesPerBook = paceSeconds != null && Number.isFinite(paceSeconds) && paceSeconds > 0
    ? paceSeconds / 60
    : null
  const readingTime = useMemo(
    () => getReadingTimeEstimate(progressInfo, minutesPerPage, minutesPerBook),
    [progressInfo, minutesPerPage, minutesPerBook],
  )
  const timeEstimate = settings.showRemainingTime ? readingTime : null
  const timeHint = paceSeconds != null
    ? 'Based on the reading pace measured from your own reading time'
    : 'Estimated at 1 min per page until enough reading history builds up'
  const [pacePopOpen, setPacePopOpen] = useState(false)
  const resetPace = async () => {
    try {
      await resetReadingPace(book.id)
      // measurement starts over: the estimate falls back to the default
      // until fresh history accumulates (heartbeats refine it again)
      setPaceSeconds(null)
      setPacePopOpen(false)
    } catch {
      // keep the old figure; the next heartbeat refreshes it anyway
      setPacePopOpen(false)
    }
  }
  // the band's own text is aria-hidden (the slider carries the value), so the
  // slider must speak the number's meaning rather than a bare "58"
  const seekValueText = useMemo(() => {
    const base = `${Math.round(Math.max(0, Math.min(1, percent)) * 100)}% read`
    const minutes = timeEstimate?.chapterMinutes ?? timeEstimate?.bookMinutes
    return minutes == null ? base : `${base}, ≈ ${formatReadingTime(minutes)} left`
  }, [percent, timeEstimate])

  // wall-clock for the bottom band (Readest StatusInfo equivalent)
  const [clock, setClock] = useState('')
  useEffect(() => {
    const fmt = () => setClock(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
    fmt()
    const t = window.setInterval(fmt, 30_000)
    return () => window.clearInterval(t)
  }, [])


  /* Grips pinned to the visual corners of the open annotation. Re-measured
     every frame because scroll, page turns, restyles and live drags all move
     the target without a React re-render; the setter keeps the previous
     object when nothing moved so this loop never triggers renders. */
  useEffect(() => {
    const source = notePop?.annotation ?? handleDragRef.current?.annotation ?? null
    if (source == null) {
      setHandlePair(null)
      return
    }
    let raf = 0
    const measure = () => {
      raf = window.requestAnimationFrame(measure)
      const view = viewRef.current
      if (!view) return
      try {
        const res = view.resolveCFI(source.cfi)
        const info = view.renderer?.getContents().find(c => c.index === res?.index)
        if (!info?.doc || typeof res.anchor !== 'function') return
        const rng = res.anchor(info.doc)
        const rects = Array.from(rng.getClientRects()).filter(r => r.width > 0 && r.height > 0)
        if (!rects.length) return
        const fr = (info.doc.defaultView?.frameElement as HTMLElement | undefined)?.getBoundingClientRect()
        if (!fr) return
        const first = rects[0]
        const last = rects[rects.length - 1]
        const next = {
          start: { x: fr.left + first.left, y: fr.top + first.bottom },
          end: { x: fr.left + last.right, y: fr.top + last.bottom },
        }
        setHandlePair(prev => (prev
          && Math.abs(prev.start.x - next.start.x) < 0.5
          && Math.abs(prev.start.y - next.start.y) < 0.5
          && Math.abs(prev.end.x - next.end.x) < 0.5
          && Math.abs(prev.end.y - next.end.y) < 0.5
          ? prev
          : next))
      } catch { /* section not loaded yet — try again next frame */ }
    }
    raf = window.requestAnimationFrame(measure)
    return () => window.cancelAnimationFrame(raf)
  }, [notePop?.annotation?.cfi, draggingHandle, viewReady])

  return (
    <div className={`reader${menuHidden ? ' chrome-hidden' : ''}${fixedLayout ? ' reader-fixed-layout' : ''}`}>
      <header className="reader-header">
        <button className="btn ghost icon-btn" onClick={onExit} title="Back to library" aria-label="Back to library"><Library size={17} strokeWidth={1.9} /></button>
        <button className="btn ghost icon-btn" onClick={() => {
          setReaderPanel(null)
          setSettingsOpen(false)
          closeFloatingMenus()
          setSidebarTab(sidebarTab === 'toc' ? null : 'toc')
        }} title="Table of contents" aria-label="Table of contents"><PanelLeft size={17} strokeWidth={1.9} /></button>
        <div className="reader-title">
          <span className="reader-book-title">{book.title}</span>
          <span className="reader-book-author">{book.author}</span>
        </div>
        <span className="top-progress-line" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0, Math.min(1, percent))})` }} /></span>
        {offlineSync.offline && (
          <span className="reader-offline-pill is-offline" title="No connection — progress and highlights will sync when you're back online">Offline</span>
        )}
        {!offlineSync.offline && offlineSync.pendingSync > 0 && (
          <span className="reader-offline-pill" title="Changes made offline are being synced">{offlineSync.pendingSync} syncing</span>
        )}
        {!isMobile && (() => {
          // reader tools: inline on desktop; phones use the bottom tab bar
          const tool = (icon: React.ReactNode, title: string, extra = '', onClick?: () => void) => (
            <button className={`btn ghost icon-btn${extra}`} onClick={onClick} title={title} aria-label={title}>
              {icon}
            </button>
          )
          return (
            <>
              {tool(<Search size={17} strokeWidth={1.9} />, 'Search (Ctrl+F)', '', () => {
                setReaderPanel(null)
                setSettingsOpen(false)
                closeFloatingMenus()
                setSidebarTab(sidebarTab === 'search' ? null : 'search')
              })}
              {tool(<NotebookPen size={17} strokeWidth={1.9} />, 'Notes & highlights', '', () => {
                setReaderPanel(null)
                setSettingsOpen(false)
                closeFloatingMenus()
                setSidebarTab(sidebarTab === 'notes' ? null : 'notes')
              })}
              {tool(<Bookmark size={16} strokeWidth={1.9} fill={isBookmarked ? 'currentColor' : 'none'} />,
                isBookmarked ? 'Remove bookmark' : 'Bookmark this page',
                ` bookmark-toggle${isBookmarked ? ' active' : ''}`, toggleCurrentBookmark)}
              {tool(<Gear size={17} strokeWidth={1.9} />, 'Settings', '', () => {
                setReaderPanel(null)
                setSidebarTab(null)
                setMarkup(null)
                setNotePop(null)
                if (viewRef.current) safeDeselect(viewRef.current)
                setSettingsOpen(true)
              })}
              {tool(<Zap size={17} strokeWidth={1.9} />, 'RSVP speed reading', rsvpMode ? ' active' : '',
                () => (rsvpMode ? closeRsvp() : setRsvpStartOpen(true)))}
              {tool(<AlignLeft size={17} strokeWidth={1.9} />, 'Paragraph mode', paraMode ? ' active' : '',
                () => void openParaMode())}
              {tool(<Headphones size={17} strokeWidth={1.9} />, 'Read aloud (TTS)', tts.active ? ' active' : '', tts.start)}
              {tool(<ArrowDownToLine size={17} strokeWidth={1.9} />, 'Auto-scroll (A)', autoOn ? ' active' : '', toggleAutoScroll)}
            </>
          )
        })()}
      </header>

      {citeReturn && (
        <div className="cite-return" role="status" aria-live="polite">
          <span className="cite-return-label">Jumped from {citeReturn.label}</span>
          <button className="btn primary small cite-return-btn" onClick={jumpToPresent}>Jump to present</button>
          <button className="btn ghost icon-btn cite-return-close" onClick={() => setCiteReturn(null)} title="Dismiss" aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}

      <div className="reader-stage-wrap">
        <div className="reader-stage" ref={containerRef} />
        {openError && (
          <div className="reader-error">
            <p>This book couldn't be opened.</p>
            <p className="theme-note">{openError}</p>
            <button className="btn primary" onClick={onExit}>Back to library</button>
          </div>
        )}
        {atmosphereMood && settings.atmosphereOn && (settings.atmosphereMusic || settings.atmosphereVisual) && (
          <>
            <button
              className={`mood-pill${moodMenuOpen ? ' open' : ''}`}
              onClick={() => setMoodMenuOpen(o => !o)}
              title={`This reading scene feels ${MOOD_LABELS[atmosphereMood.mood].toLowerCase()} (${atmosphereMood.source === 'ai' ? 'AI' : 'local'}) — click for track controls`}
            >
              <span className="mood-ico">{(() => { const Ico = MOOD_ICONS[atmosphereMood.mood]; return <Ico size={14} strokeWidth={2} /> })()}</span>
              <span className="mood-name">{MOOD_LABELS[atmosphereMood.mood]}</span>
              {musicEnabled && ambient.playing && (
                <span className="mood-music"><Music size={11} strokeWidth={2.2} /> {ambient.source === 'pad' ? 'pad' : 'online'}</span>
              )}
              {moodMuted && <span className="mood-music muted"><VolumeX size={11} strokeWidth={2.2} /> muted</span>}
            </button>
            {moodMenuOpen && (
              <>
                <div className="mood-pop-backdrop" onMouseDown={() => setMoodMenuOpen(false)} />
                <div className="mood-pop" role="dialog" aria-label="Atmosphere controls">
                  <header className="mood-pop-head">
                    <span className="mood-pop-title">
                      {(() => { const Ico = MOOD_ICONS[atmosphereMood.mood]; return <Ico size={13} /> })()}
                      {MOOD_LABELS[atmosphereMood.mood]} <span className="mood-pop-source">{atmosphereMood.source === 'ai' ? 'AI' : 'local'}</span>
                    </span>
                    <button className="modal-close" onClick={() => setMoodMenuOpen(false)} title="Close (Esc)" aria-label="Close"><X size={14} /></button>
                  </header>
                  <p className="mood-pop-track">
                    {musicEnabled && ambient.playing
                      ? ambient.trackTitle ?? 'Ambient pad'
                      : 'Music off'}
                  </p>
                  {settings.atmosphereMusic && (
                    <div className="mood-pop-actions">
                      <button className="chip" onClick={() => { ambient.skip(); setMoodMenuOpen(false) }}
                        disabled={!musicEnabled || !ambient.playing}
                        title="Play the next track for this mood"
                      ><SkipForward size={12} /> Skip track</button>
                      <button className="chip" onClick={() => setMoodMuted(m => !m)}
                        title={moodMuted ? 'Unmute for this chapter' : 'Mute until the next chapter'}
                      >{moodMuted ? <Volume2 size={12} /> : <VolumeX size={12} />} {moodMuted ? 'Unmute' : 'Mute'}</button>
                    </div>
                  )}
                  {atmosphereMood.source === 'local' && (
                    <div className="mood-pop-actions">
                      <button className="chip" onClick={() => void reclassifyMoods()} disabled={moodBusy}
                        title="Drop the cached chapter moods and classify again with the AI provider"
                      ><RefreshCw size={12} className={moodBusy ? 'spin' : ''} /> {moodBusy ? 'Classifying…' : 'Re-classify (AI)'}</button>
                    </div>
                  )}
                  <p className="mood-pop-note">Mute lasts until the next chapter. Music ducks automatically while the reader voice speaks.</p>
                </div>
              </>
            )}
          </>
        )}
        {settings.brightness < 1 && (
          <div className="brightness-overlay" style={{ opacity: 1 - settings.brightness }} />
        )}
        {isBookmarked && (
          <button
            className="bookmark-ribbon"
            onClick={toggleCurrentBookmark}
            title="Remove bookmark"
            aria-label="Remove bookmark"
          >
            <svg preserveAspectRatio="none" viewBox="0 0 100 100">
              <polygon points="100 100, 50 74, 0 100, 0 0, 100 0" />
            </svg>
          </button>
        )}
        {footnote && viewRef.current?.book && (
          <FootnotePopup
            book={viewRef.current.book}
            anchor={footnote.a}
            href={footnote.href}
            settings={settings}
            isDark={isDark}
            fonts={fonts.fonts}
            onClose={() => setFootnote(null)}
          />
        )}
        {settings.showStickyProgressBar && !isMobile && (
          <div className="bottom-band">
            <div
              className="sticky-progress sticky-seek"
              role="slider"
              aria-label="Jump to location"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(percent * 100)}
              aria-valuetext={seekValueText}
              title="Jump to location"
              onClick={e => {
                const rect = e.currentTarget.getBoundingClientRect()
                const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
                safeNav(() => viewRef.current?.goToFraction(frac))
              }}
            >
              <div className="sticky-progress-track">
                <div
                  className="sticky-progress-fill"
                  style={{ width: `${Math.max(0, Math.min(1, percent)) * 100}%` }}
                />
                {ticks.map((f, i) => (
                  <div
                    key={i}
                    className="sticky-progress-tick"
                    style={{ left: `${Math.max(0, Math.min(1, f)) * 100}%` }}
                  />
                ))}
              </div>
            </div>
            <span className="bottom-band-info">
              {timeEstimate?.chapterMinutes != null && (
                <span className="bb-pill" aria-hidden="true" title={`Estimated reading time left in this chapter — ${timeHint.toLowerCase()}`}>
                  ≈ {formatReadingTime(timeEstimate.chapterMinutes)} chapter
                </span>
              )}
              {timeEstimate?.bookMinutes != null && (
                <button
                  className="bb-pill bb-pill-book"
                  onClick={() => setPacePopOpen(o => !o)}
                  aria-expanded={pacePopOpen}
                  aria-label={`Estimated reading time left in this book: ≈ ${formatReadingTime(timeEstimate.bookMinutes)}. ${timeHint}. Open pace options`}
                  title={`Estimated reading time left in this book — ${timeHint.toLowerCase()}. Click for pace options.`}
                >
                  ≈ {formatReadingTime(timeEstimate.bookMinutes)} book
                </button>
              )}
              <span className="bb-clock" aria-hidden="true" title="Current time">{clock}</span>
              <span className="bb-pct" aria-hidden="true">{Math.round(percent * 100)}%</span>
            </span>
            {pacePopOpen && (
              <div className="pace-pop" role="dialog" aria-label="Reading pace">
                <p className="pace-pop-title">
                  {timeEstimate?.bookMinutes != null
                    ? `≈ ${formatReadingTime(timeEstimate.bookMinutes)} left in this book`
                    : 'No estimate yet'}
                </p>
                <p className="pace-pop-note">
                  {paceSeconds != null
                    ? 'Measured from the pace of your own reading — pages turned while reading, not time spent in menus or notes.'
                    : 'No measurement yet — it builds up as you read.'}
                </p>
                {paceSeconds != null && (
                  <button className="chip" onClick={() => void resetPace()}>
                    Re-measure from now
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {isMobile && (
        <footer className="reader-footer mobile-reader-footer">
          <MobileReaderBar
            activePanel={readerPanel}
            assistantActive={sidebarTab === 'assistant'}
            showAssistant={settings.showAiSidebar}
            onPanel={p => {
              if (p) {
                setSidebarTab(null)
                setSettingsOpen(false)
                setMarkup(null)
                setNotePop(null)
                if (viewRef.current) safeDeselect(viewRef.current)
              }
              setReaderPanel(p)
            }}
            onContents={() => {
              setReaderPanel(null)
              setSettingsOpen(false)
              setMarkup(null)
              setNotePop(null)
              if (viewRef.current) safeDeselect(viewRef.current)
              setSidebarTab(sidebarTab === 'toc' ? null : 'toc')
            }}
            onNotes={() => {
              setReaderPanel(null)
              setSettingsOpen(false)
              setMarkup(null)
              setNotePop(null)
              if (viewRef.current) safeDeselect(viewRef.current)
              setSidebarTab(sidebarTab === 'notes' ? null : 'notes')
            }}
            onAssistant={() => {
              setReaderPanel(null)
              setSettingsOpen(false)
              setMarkup(null)
              setNotePop(null)
              if (viewRef.current) safeDeselect(viewRef.current)
              setSidebarTab(sidebarTab === 'assistant' ? null : 'assistant')
            }}
          />
        </footer>
      )}

      <ReaderPanels
        panel={readerPanel}
        onClose={() => setReaderPanel(null)}
        settings={settings}
        onChange={onSettingsChange}
        isDark={isDark}
        percent={percent}
        scrub={scrub}
        setScrub={setScrub}
        chapterLabel={chapterLabel}
        pageTotal={pageTotal}
        progressInfo={progressInfo}
        timeEstimate={timeEstimate}
        timeHint={timeHint}
        onGoToFraction={v => { if (viewRef.current) safeNav(() => viewRef.current!.goToFraction(v)) }}
        onPrev={() => go('left')}
        onNext={() => go('right')}
        bookmarked={isBookmarked}
        onToggleBookmark={toggleCurrentBookmark}
        onSearch={() => {
          setReaderPanel(null)
          setSidebarTab('search')
        }}
        onOpenSettings={() => {
          setReaderPanel(null)
          setSidebarTab(null)
          setSettingsOpen(true)
        }}
        tts={tts}
        rsvpActive={!!rsvpMode}
        onRsvp={() => {
          setReaderPanel(null)
          if (rsvpMode) closeRsvp()
          else setRsvpStartOpen(true)
        }}
        paraActive={!!paraMode}
        onPara={() => {
          setReaderPanel(null)
          void openParaMode()
        }}
        autoOn={autoOn}
        onAuto={() => {
          setReaderPanel(null)
          toggleAutoScroll()
        }}
      />

      {(markup || notePop) && !draggingHandle && (
        <SelectionToolbar
          // a new plain selection must remount the toolbar: editingNote /
          // noteDraft initialized from the PREVIOUS annotation otherwise
          // leaked into the next selection (all plain selections shared the
          // 'selection' key). Coordinates disambiguate selections.
          key={notePop?.annotation.id ?? `sel:${markup?.x ?? 0}x${markup?.y ?? 0}`}
          x={markup?.x ?? notePop?.x ?? 0}
          y={markup?.y ?? notePop?.y ?? 0}
          customs={settings.customHighlightColors}
          tools={settings.annotationTools}
          onHighlight={highlightSelection}
          onUnderline={underlineSelection}
          onSquiggly={squigglySelection}
          onNote={() => { void noteSelection() }}
          onCopy={copySelection}
          onQuote={() => {
            if (markup) {
              setQuoteText(markup.range.toString().trim().slice(0, 600))
              setMarkup(null)
              setNotePop(null)
              if (viewRef.current) safeDeselect(viewRef.current)
            }
          }}
          onTTS={readSelection}
          onLookup={() => { void lookupSelection() }}
          onTranslate={translateSelection}
          onAskAI={askAi}
          onFix={proofreadSelection}
          onClose={() => {
            setMarkup(null)
            setNotePop(null)
            if (viewRef.current) safeDeselect(viewRef.current)
          }}
          annotation={notePop?.annotation}
          onAnnotationPatch={patch => {
            if (!notePop) return
            void notebookRef.current.updateAnnotation(notePop.annotation.id, patch)
            setNotePop(p => (p ? { ...p, annotation: { ...p.annotation, ...patch } } : p))
          }}
          onAnnotationDelete={notePop ? deleteNote : undefined}
          onAnnotationClose={() => {
            setNotePop(null)
            if (viewRef.current) safeDeselect(viewRef.current)
          }}
          annotationStartEditing={notePop?.startEditing}
          aboveY={notePop?.aboveY}
        />
      )}

      {handlePair && (notePop || draggingHandle) && (
        <>
          <span
            className={`range-edit-handle range-edit-handle-start${draggingHandle === 'start' ? ' dragging' : ''}`}
            style={{
              ...(draggingHandle === 'start' && dragPoint
                ? { left: dragPoint.x, top: dragPoint.y }
                : { left: handlePair.start.x, top: handlePair.start.y }),
              ...(notePop?.annotation ? { background: highlightColorHex(notePop.annotation.color) } : {}),
            }}
            title="Drag to move the start of the highlight"
            onPointerDown={beginHandleDrag('start')}
            onPointerMove={moveHandleDrag}
            onPointerUp={endHandleDrag}
            onPointerCancel={cancelHandleDrag}
          />
          <span
            className={`range-edit-handle range-edit-handle-end${draggingHandle === 'end' ? ' dragging' : ''}`}
            style={{
              ...(draggingHandle === 'end' && dragPoint
                ? { left: dragPoint.x, top: dragPoint.y }
                : { left: handlePair.end.x, top: handlePair.end.y }),
              ...(notePop?.annotation ? { background: highlightColorHex(notePop.annotation.color) } : {}),
            }}
            title="Drag to move the end of the highlight"
            onPointerDown={beginHandleDrag('end')}
            onPointerMove={moveHandleDrag}
            onPointerUp={endHandleDrag}
            onPointerCancel={cancelHandleDrag}
          />
        </>
      )}

      {quoteText && (
        <QuoteCardDialog
          text={quoteText}
          bookTitle={book.title}
          bookAuthor={book.author}
          onClose={() => setQuoteText(null)}
        />
      )}

      {characterPop && (
        <CharacterPopup
          x={characterPop.x}
          y={characterPop.y}
          character={characterPop.character}
          chapterLabel={chapterLabelFor}
          onJumpToAppearance={jumpToSection}
          onAskAbout={askAboutCharacter}
          onClose={() => setCharacterPop(null)}
        />
      )}

      {dictPop && (
        <LookupPopup
          x={dictPop.x}
          y={dictPop.y}
          word={dictPop.word}
          lang={dictPop.lang}
          mode={dictPop.mode}
          entries={dictPop.entries}
          aiResult={dictPop.aiResult}
          aiError={dictPop.aiError}
          aiErrorInfo={dictPop.aiErrorInfo}
          loading={dictPop.loading}
          error={dictPop.error}
          needsConfig={dictPop.needsConfig}
          fontSize={settings.aidsFontSize}
          onFontSizeChange={size => onSettingsChange({ aidsFontSize: size })}
          onRetry={dictPop.mode === 'ai' && dictPop.aiReq
            ? () => void runAiLookup(dictPop.aiReq!)
            : undefined}
          onTranslate={() => {
            setTransPop({ x: dictPop.x, y: dictPop.y, text: dictPop.word, from: dictPop.lang, bookId: book.id })
            setDictPop(null)
          }}
          onClose={() => setDictPop(null)}
        />
      )}

      {transPop && (
        <TranslatePopup
          x={transPop.x}
          y={transPop.y}
          text={transPop.text}
          from={transPop.from}
          bookId={transPop.bookId}
          target={settings.translateLang}
          engine={settings.translateEngine}
          fontSize={settings.aidsFontSize}
          onEngineChange={engine => onSettingsChange({ translateEngine: engine })}
          onTargetChange={lang => onSettingsChange({ translateLang: lang })}
          onFontSizeChange={size => onSettingsChange({ aidsFontSize: size })}
          onClose={() => setTransPop(null)}
        />
      )}

      {proofPop && (
        <ProofreadPopup
          x={proofPop.x}
          y={proofPop.y}
          initialPattern={proofPop.text}
          saving={proofSaving}
          onSave={input => void saveProofreadRule(input)}
          onManage={() => {
            setProofPop(null)
            setProofRulesOpen(true)
          }}
          onClose={() => setProofPop(null)}
        />
      )}

      {proofRulesOpen && (
        <ProofreadRulesPanel
          rules={proofread.rules}
          onAdd={input => void saveProofreadRule(input)}
          onToggle={(id, enabled) => void proofread.updateRule(id, { enabled })}
          onRemove={id => void proofread.removeRule(id)}
          onClose={() => setProofRulesOpen(false)}
        />
      )}


      {viewRef.current && sidebarTab && (
        <ReaderSidebar
          view={viewRef.current}
          tab={sidebarTab}
          bookId={book.id}
          currentIndex={currentSection}
          currentCfi={locationCfi}
          onBrowse={startBrowse}
          onSelectTab={setSidebarTab}
          onClose={() => setSidebarTab(null)}
          notebookLoading={notebook.loading}
          annotations={notebook.annotations}
          notes={notebook.notes}
          bookmarks={notebook.bookmarks}
          onOpenAnnotation={openAnnotation}
          onRemoveAnnotation={a => void notebook.removeAnnotation(a.id)}
          onNoteAnnotation={(a, note) => void notebook.updateAnnotation(a.id, { note })}
          onAddNote={content => void notebook.addNote(content)}
          onUpdateNote={(id, content) => void notebook.updateNote(id, content)}
          onRemoveNote={id => void notebook.removeNote(id)}
          onOpenBookmark={openBookmark}
          onRemoveBookmark={id => void notebook.removeBookmark(id)}
          showCharactersSidebar={settings.showCharactersSidebar}
          showAiSidebar={settings.showAiSidebar}
          assistant={{
            bookId: book.id,
            bookTitle: book.title,
            initialContext: initialAiContext,
            getSelectionContext,
            getReaderContext,
            indexBook: indexBookForAI,
            onSaveNote: content => notebook.addNote(content),
            onConsumeInitialContext: consumeInitialAiContext,
            onOpenSettings: () => {
              setSidebarTab(null)
              setSettingsOpen(true)
            },
            onCiteJump: handleCiteJump,
          }}
          characters={{
            currentSection: currentSection ?? 0,
            language: book.language ?? null,
            chapterLabel: chapterLabelFor,
            onVoicesChanged: theatre.notifyVoicesChanged,
            ensureIndex: ensureBookIndex,
            onAskAbout: askAboutCharacter,
            onJumpToSection: jumpToSection,
            onCastChanged: refreshCast,
            bgState: bgCharState,
            runBgExtraction: runBgCharacterExtraction,
            controlBgExtraction: controlBgCharacterExtraction,
          }}
        />
      )}

      {settingsOpen && (
        <SettingsDrawer
          settings={settings}
          fonts={fonts.fonts}
          onUploadFont={file => void fonts.upload(file)}
          onDeleteFont={id => void fonts.remove(id)}
          onChange={onSettingsChange}
          onResetBook={resetBookSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {helpOpen && <KeyboardHelp onClose={() => setHelpOpen(false)} />}

      {autoOn && (
        <AutoScrollPill
          speed={settings.autoScrollSpeed}
          paused={autoPaused}
          onAdjust={d => onSettingsChange({
            autoScrollSpeed: Math.min(500, Math.max(25, settings.autoScrollSpeed + d * 10)),
          })}
          onTogglePause={() => setAutoPaused(p => !p)}
          onStop={stopAutoScroll}
        />
      )}

      {tts.active && (
        <TTSBar tts={tts} chapters={chapters} currentSection={currentSection}
          theatreEnabled={THEATRE_PAUSED ? false : theatre.enabled}
          theatreAvailable={THEATRE_PAUSED ? null : theatre.aiAvailable}
          noDialogue={!THEATRE_PAUSED && currentSection != null && !theatre.sectionHasDialogue(currentSection)}
          onToggleTheatre={THEATRE_PAUSED ? undefined : theatre.toggle}
          speaker={THEATRE_PAUSED ? null : theatre.speaking} />
      )}
      {tts.error && (
        <div className="tts-error" role="status">{tts.error}</div>
      )}

      {rsvpStartOpen && (
        <RsvpStartDialog
          hasSelection={!!markupRef.current}
          wpm={settings.rsvpWpm}
          speakOn={settings.rsvpSpeak}
          onWpmChange={wpm => onSettingsChange({ rsvpWpm: wpm })}
          onSpeakChange={speak => onSettingsChange({ rsvpSpeak: speak })}
          onStart={startRsvp}
          onClose={() => setRsvpStartOpen(false)}
        />
      )}

      {rsvpMode && (
        <RsvpOverlay
          state={rsvpView}
          speakOn={rsvpMode.speakOn}
          paused={rsvpMode.speakOn ? tts.paused : rsvpPaused}
          ttsRate={settings.ttsRate}
          wpm={settings.rsvpWpm}
          onPauseToggle={() => {
            if (rsvpMode.speakOn) tts.togglePause()
            else {
              const next = !rsvpPaused
              setRsvpPaused(next)
              rsvpPausedRef.current = next
              if (next) rsvpStopTimer()
              else rsvpStartTimer()
            }
          }}
          onPrev={() => rsvpStep(-1)}
          onNext={() => rsvpStep(1)}
          onSpeedDown={() => rsvpSpeed(-10)}
          onSpeedUp={() => rsvpSpeed(10)}
          onExit={closeRsvp}
        />
      )}

      {mediaViewer?.kind === 'image' && (
        <ImageViewer
          images={mediaViewer.images}
          index={mediaViewer.index}
          onClose={closeMedia}
          onIndexChange={showImage}
        />
      )}
      {mediaViewer?.kind === 'table' && (
        <TableViewer html={mediaViewer.html} onClose={closeMedia} />
      )}

      {completion && (
        <CompletionSheet
          info={completion}
          title={book.title}
          author={book.author}
          series={book.series}
          onClose={() => setCompletion(null)}
          onMarkFinished={markBookCompleted}
          onRestart={restartBook}
          onStartNext={onOpenBook ? startNextInSeries : null}
        />
      )}

      {paraMode && (
        <ParagraphOverlay
          label={paraMode.label}
          block={paraMode.blocks[paraMode.idx]!}
          pos={{ block: paraMode.idx, total: paraMode.blocks.length }}
          paused={tts.active && tts.paused}
          onPrev={() => paraNav(-1)}
          onNext={() => paraNav(1)}
          onTogglePause={paraPlay}
          onExit={() => {
            // leaving the presentation must end its read-aloud (mirrors
            // closeRsvp) — otherwise audio keeps going with no overlay
            if (tts.active) tts.stop()
            setParaMode(null)
            paraRef.current = null
          }}
        />
      )}

      {browse && (
        <div className="browse-bar">
          <button className="btn ghost icon-btn" onClick={() => browseStep(-1)}
            title="Previous annotation" aria-label="Previous annotation"><ChevronLeft size={16} /></button>
          <span className="browse-info">
            {browse.index + 1} / {browse.cfis.length} highlight{browse.cfis.length === 1 ? '' : 's'}
          </span>
          <button className="btn ghost icon-btn" onClick={() => browseStep(1)}
            title="Next annotation" aria-label="Next annotation"><ChevronRight size={16} /></button>
          <button className="btn ghost icon-btn" onClick={() => setBrowse(null)}
            title="Close (Esc)" aria-label="Close browse"><X size={16} /></button>
        </div>
      )}

      {standby && (
        <div
          className="standby-overlay"
          // the global pointerdown waker dismisses standby — that event must
          // pass through. But the SAME tap's click/mouseup would then land in
          // the book doc and turn the page / toggle chrome on wake, so the
          // overlay swallows everything after pointerdown.
          onClick={e => e.stopPropagation()}
          onMouseUp={e => e.stopPropagation()}
        >
          {book.cover_url && <img src={book.cover_url} alt="" />}
          <h3>{book.title}</h3>
          <p>Standby — tap anywhere to resume</p>
        </div>
      )}
    </div>
  )
}
