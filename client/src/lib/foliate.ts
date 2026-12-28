export interface TOCItem {
  label: string
  href: string
  subitems?: TOCItem[]
}

export interface SearchOptions {
  query: string
  /** search only this section (foliate #searchSection) */
  index?: number
  matchCase?: boolean
  matchWholeWords?: boolean
  matchDiacritics?: boolean
}

export interface SearchMatch {
  cfi: string
  excerpt?: string
}

export interface SearchChapterYield {
  label: string
  subitems: SearchMatch[]
}

export type SearchYield = { progress?: number } | SearchChapterYield | SearchMatch | string

export interface FolAnnotation {
  type: 'highlight' | 'underline'
  value: string
  color?: string
  note?: string
  /** 'squiggly' renders the underline wavy (kind stays underline) */
  style?: 'squiggly'
}

export interface FolViewElement extends HTMLElement {
  open(input: string | Blob | File): Promise<void>
  isFixedLayout?: boolean
  init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>
  close(): void
  goTo(target: string | number | { fraction: number }): Promise<void>
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  /** current reading location (foliate-view getter): { index, cfi, fraction } */
  currentLocation?: { index: number; cfi?: string; fraction?: number }
  getSectionFractions(): number[]
  goToFraction(frac: number): Promise<void>
  search(opts: SearchOptions): AsyncGenerator<SearchYield, void, unknown>
  clearSearch(): void
  addAnnotation(annotation: FolAnnotation, remove?: boolean): Promise<{ index: number; label: string } | undefined>
  deleteAnnotation(annotation: FolAnnotation): Promise<{ index: number; label: string } | undefined>
  showAnnotation(annotation: FolAnnotation): Promise<void>
  deselect(): void
  getCFI(index: number, range: Range): string
  /** ECFI -> the section holding it plus a range factory for that section */
  resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range }
  book: any
  resolveNavigation(target: string | number | { fraction: number }):
    { index: number; anchor?: (doc: Document) => Range | null } | undefined
  renderer?: {
    setStyles?: (css: string) => void
    setPageMaterial?: (css: string) => void
    setAttribute(name: string, value: string): void
    getAttribute(name: string): string | null
    removeAttribute(name: string): void
    addEventListener(type: string, handler: EventListener): void
    removeEventListener(type: string, handler: EventListener): void
    scrollBy(dx: number, dy: number): void
    scrollToAnchor(anchor: Range, select?: boolean): Promise<void>
    getContents(): { index: number; doc?: Document; overlayer?: unknown }[]
    /** current scroll geometry; available on foliate's paginator/scroller */
    size?: number
    start?: number
    end?: number
    viewSize: number
    columnCount: number
    /** no next section with content, and this is the last page of it */
    atEnd?: boolean
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'foliate-view': FolViewElement
  }
}
