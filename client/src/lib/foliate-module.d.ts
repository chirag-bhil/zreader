declare module 'foliate-js/view.js' {
  export function makeBook(input: unknown): Promise<any>
}

declare module 'foliate-js/overlayer.js' {
  export class Overlayer {
    constructor(doc: Document)
    add(key: string, range: Range, func: unknown, opts?: unknown): void
    remove(key: string): void
    hitTest(e: MouseEvent): [string | undefined, Range | undefined]
    static highlight(rects: unknown[], options?: { color?: string }): SVGElement
    static underline(rects: unknown[], options?: { color?: string }): SVGElement
    static outline(rects: unknown[], options?: Record<string, unknown>): SVGElement
    static strikethrough(rects: unknown[], options?: Record<string, unknown>): SVGElement
    static squiggly(rects: unknown[], options?: Record<string, unknown>): SVGElement
  }
}

declare module 'foliate-js/epubcfi.js' {
  export const isCFI: RegExp
  export function collapse(x: string, toEnd?: boolean): string
  export function parse(cfi: string): unknown
  export function compare(a: string, b: string): number
}

declare module 'foliate-js/footnotes.js' {
  export class FootnoteHandler extends EventTarget {
    detectFootnotes: boolean
    handle(book: unknown, e: Event): Promise<void> | undefined
  }
}