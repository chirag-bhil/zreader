export type BookStatus = 'unread' | 'reading' | 'paused' | 'completed'

export interface Book {
  id: string
  title: string
  author: string
  size: number
  mime: string
  publisher: string | null
  language: string | null
  published_date: string | null
  description: string | null
  series: string | null
  series_index: number | null
  page_count: number | null
  favorite: boolean
  status: BookStatus | null
  collections: string[]
  tags: string[]
  created_at: number
  /** last progress save (last-read time); 0 for never-opened books */
  updated_at: number
  progress_cfi: string | null
  progress_fraction: number | null
  /** first time the reader reached the end — informational only; a completed
   *  book stays openable, re-readable and fully annotated */
  completed_at: number | null
  cover_url: string | null
  file_url: string
}

export interface BookPatch {
  title?: string
  author?: string
  publisher?: string | null
  language?: string | null
  published_date?: string | null
  description?: string | null
  series?: string | null
  series_index?: number | null
  favorite?: boolean
  status?: BookStatus | null
}

export interface MetadataCandidate {
  key: string
  title: string
  author: string
  year: number | null
  publisher: string
  language: string
  coverId: number | null
  subjects?: string[]
  languages?: string[]
  editionCount?: number
  rating?: number | null
  ratingCount?: number | null
}

export interface Collection {
  id: string
  name: string
  count: number
  created_at: number
}

export interface Tag {
  id: string
  name: string
  count: number
  created_at: number
}

export type ThemeName =
  | 'default' | 'gray' | 'sepia' | 'grass' | 'cherry' | 'sky'
  | 'solarized' | 'gruvbox' | 'nord' | 'contrast' | 'sunset'

export type ThemeMode = 'light' | 'dark' | 'auto'

/** user-created theme: a 3-color seed per mode, saved in localStorage */
export interface CustomTheme {
  name: string
  label: string
  colors: {
    light: { bg: string; fg: string; primary: string }
    dark: { bg: string; fg: string; primary: string }
  }
}

export interface Annotation {
  id: string
  book_id: string
  cfi: string
  kind: 'highlight' | 'underline'
  color: string | null
  note: string | null
  excerpt: string | null
  /** 'squiggly' renders an underline as a wavy line */
  style: 'squiggly' | null
  /** true = apply to every text occurrence in the book */
  global: boolean
  created_at: number
  updated_at: number
}

export interface Bookmark {
  id: string
  book_id: string
  cfi: string
  label: string
  created_at: number
}

export interface BookNote {
  id: string
  book_id: string
  content: string
  created_at: number
  updated_at: number
}

export interface ProofreadRule {
  id: string
  book_id: string | null
  pattern: string
  replacement: string
  case_sensitive: boolean
  whole_word: boolean
  is_regex: boolean
  enabled: boolean
  rule_order: number
}

export type AnnotationInput = {
  /** client-generated id for offline sync — the server upserts on it */
  id?: string
  cfi: string
  kind: 'highlight' | 'underline'
  color?: string | null
  note?: string | null
  excerpt?: string | null
  style?: 'squiggly' | null
  global?: boolean
}

export type TapZoneMode = 'off' | 'sides' | 'grid'

export interface ReaderSettings {
  flow: 'paginated' | 'scrolled'
  fontFamily: string
  fontSize: number
  lineHeight: number
  theme: string
  themeMode: ThemeMode
  customThemes: CustomTheme[]
  texture: string
  textureOpacity: number
  textureScale: number
  pageDepth: number
  pageWidth: number
  gap: number
  tapZones: TapZoneMode
  zoom: number
  brightness: number
  autoScrollSpeed: number
  standbyMinutes: number
  ttsRate: number
  ttsVoice: string
  ttsSentenceGap: number
  ttsParagraphGap: number
  translateLang: string
  lookupMode: 'dictionary' | 'ai'
  translateEngine: 'free' | 'ai'
  aidsFontSize: number
  keepScreenOn: boolean
  focusMode: boolean
  rsvpWpm: number
  rsvpSpeak: boolean
  /* typography + layout (Readest Layout panel port) */
  wordSpacing: number
  letterSpacing: number
  textIndent: number
  paragraphMargin: number
  fullJustification: boolean
  hyphenation: boolean
  pageMarginTop: number
  pageMarginBottom: number
  pageMarginLeft: number
  pageMarginRight: number
  maxColumnCount: number
  maxBlockSize: number
  atmosphereOn: boolean
  atmosphereMusic: boolean
  atmosphereVolume: number
  atmosphereVisual: boolean
  atmosphereVisualStrength: number
  atmosphereTint: boolean
  /* open the most recently read book straight into the reader on launch */
  resumeLastBook: boolean
  /* paginated page-turn animation style (View Transitions based) */
  pageTurnAnimation: 'none' | 'slide' | 'curl' | 'flip' | 'fade'
  /* AI cast tracker: extract characters as the reader progresses */
  aiCharacters: boolean
  /* reader sidebar visibility — both sections remain available to direct actions */
  showCharactersSidebar: boolean
  showAiSidebar: boolean
  /* annotation styling (Readest HighlightColorsEditor port) */
  customHighlightColors: { hex: string; label: string }[]
  highlightOpacity: number
  /* which tools appear in the selection toolbar (Readest toolbar customizer) */
  annotationTools: string[]
  /* footer chrome (Readest ports) */
  showStickyProgressBar: boolean
  showRemainingTime: boolean
}

export interface UploadedFont {
  id: string
  name: string
  mime: string
  size: number
  created_at: number
}
