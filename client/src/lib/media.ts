// Image/table tap detection for the fullscreen media viewers (Readest
// parity: ImageViewer/TableViewer). A tap on an image or table zooms it
// fullscreen; a page-filling one rides the tap zones instead (the
// center/menu slot opens it, the sides still turn pages).

export type MediaTarget =
  | { kind: 'image'; src: string; alt: string; el: Element }
  | { kind: 'table'; html: string; el: Element }

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface SectionImage {
  src: string
  alt: string
  cfi: string | null
}

export type MediaFit = 'small' | 'inline' | 'page' | 'unknown'

// below this visible size a tap acts on the tap zones / link instead —
// decorative icon images must not open a fullscreen viewer
export const MIN_MEDIA_PX = 40

const XLINK_NS = 'http://www.w3.org/1999/xlink'

const isElement = (t: EventTarget | null): t is Element =>
  !!t && (t as Node).nodeType === 1

// Duokan marks images that must not be enlarged (footnote thumbs etc.)
export const isImageExcluded = (el: Element): boolean =>
  el.getAttribute('zy-enlarge-src') === 'none' || el.hasAttribute('zy-footnote')

export const svgImageHref = (svg: Element): string | null => {
  const image = svg.querySelector('image')
  if (!image) return null
  return image.getAttribute('href')
    || image.getAttributeNS(XLINK_NS, 'href')
    || null
}

export const svgImageAlt = (svg: Element): string =>
  (svg.querySelector('title')?.textContent ?? '').trim()

// Readest detectMediaTarget: img → svg <image> → table (the clicked node
// itself or its nearest such ancestor)
export const detectMediaTarget = (target: EventTarget | null): MediaTarget | null => {
  if (!isElement(target)) return null
  if (target.localName === 'img') {
    if (isImageExcluded(target)) return null
    const src = (target as HTMLImageElement).src
    if (!src) return null
    return {
      kind: 'image',
      src,
      alt: (target.getAttribute('alt') ?? '').trim(),
      el: target,
    }
  }
  const svg = target.closest('svg')
  if (svg) {
    const href = svgImageHref(svg)
    if (href && !isImageExcluded(svg)) {
      return { kind: 'image', src: href, alt: svgImageAlt(svg), el: svg }
    }
  }
  const table = target.localName === 'table' ? target : target.closest('table')
  if (table) return { kind: 'table', html: table.outerHTML, el: table }
  return null
}

// The part of the section frame visible in the parent window, expressed in
// the frame's own coordinates — foliate expands the frame to the full flow
// width (pageCount × pageWidth) and slides it through the window, while
// element rects and click coordinates live inside the frame. Same math as
// the reader's tap-zone geometry.
export const visibleViewportRect = (frame: Rect, pvW: number, pvH: number): Rect | null => {
  const left = Math.max(0, -frame.left)
  const top = Math.max(0, -frame.top)
  const width = Math.min(frame.width, pvW - frame.left) - left
  const height = Math.min(frame.height, pvH - frame.top) - top
  if (width <= 0 || height <= 0) return null
  return { left, top, width, height }
}

export const intersectRects = (a: Rect, b: Rect): Rect | null => {
  const left = Math.max(a.left, b.left)
  const top = Math.max(a.top, b.top)
  const right = Math.min(a.left + a.width, b.left + b.width)
  const bottom = Math.min(a.top + a.height, b.top + b.height)
  if (right <= left || bottom <= top) return null
  return { left, top, width: right - left, height: bottom - top }
}

export const rectTappable = (visible: Rect | null): boolean =>
  !!visible && visible.width >= MIN_MEDIA_PX && visible.height >= MIN_MEDIA_PX

// at least half the visible page → the tap zones keep turning pages
// (their center opens the viewer) instead of zooming outright
export const rectFillsViewport = (visible: Rect | null, viewport: Rect): boolean =>
  !!visible && visible.width * visible.height >= (viewport.width * viewport.height) / 2

export interface MediaMeasure {
  visible: Rect | null
  viewport: Rect
}

export const measureMedia = (el: Element, doc: Document): MediaMeasure | null => {
  const win = doc.defaultView
  const fr = win?.frameElement?.getBoundingClientRect()
  if (!fr || !fr.width || !fr.height) return null
  const viewport = visibleViewportRect(
    { left: fr.left, top: fr.top, width: fr.width, height: fr.height },
    win?.parent?.innerWidth ?? fr.width,
    win?.parent?.innerHeight ?? fr.height,
  )
  if (!viewport) return null
  return { visible: intersectRects(el.getBoundingClientRect(), viewport), viewport }
}

export const classifyMediaFit = (el: Element, doc: Document): MediaFit => {
  const m = measureMedia(el, doc)
  if (!m) return 'unknown'
  if (!rectTappable(m.visible)) return 'small'
  return rectFillsViewport(m.visible, m.viewport) ? 'page' : 'inline'
}

// Every image of the rendered section in document order so the viewer can
// page through them and caption each with its own description (Readest
// #5232). Exclusions match detectMediaTarget so the pressed image is
// always part of its own list.
export const collectSectionImages = (
  doc: Document,
  index: number,
  getCFI: (index: number, range: Range) => string | null,
): SectionImage[] => {
  const images: SectionImage[] = []
  const cfiOf = (node: Element): string | null => {
    try {
      const range = doc.createRange()
      range.selectNodeContents(node)
      return getCFI(index, range)
    } catch {
      return null
    }
  }
  doc.querySelectorAll('img, svg').forEach(el => {
    if (isImageExcluded(el)) return
    if (el.localName === 'img') {
      const src = (el as HTMLImageElement).src
      if (src && el.parentNode) {
        images.push({ src, alt: (el.getAttribute('alt') ?? '').trim(), cfi: cfiOf(el) })
      }
    } else {
      const href = svgImageHref(el)
      if (href) images.push({ src: href, alt: svgImageAlt(el), cfi: cfiOf(el) })
    }
  })
  return images
}

// foliate revokes a section's blob: URLs when it unloads, which a
// background page-turn (TTS auto-advance) can do while the viewer is open —
// re-mint the images as the viewer's own URLs (revoked on close) so
// prev/next and late loads keep working. data:/http sources are already
// stable and pass through; a failed fetch keeps the original.
export const toStableImageSrc = async (src: string): Promise<string> => {
  if (!src.startsWith('blob:')) return src
  try {
    const res = await fetch(src)
    if (!res.ok) return src
    const blob = await res.blob()
    return URL.createObjectURL(blob)
  } catch {
    return src
  }
}
