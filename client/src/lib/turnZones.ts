/* Page-turn zones for the highlight resize grips (ReaderView). While a grip
   is dragged, holding it in the flip band at the page's leading / trailing
   edge turns a page. Pure geometry — the DOM side lives in the caller. */

export interface SliceRects {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

export interface SliceGeo {
  /** the section frame in client coords (the whole flow, wider than the view) */
  frame: SliceRects
  /** the part of the frame that is inside the reader viewport */
  visLeft: number
  visRight: number
  visTop: number
  visBottom: number
  /** page turns advance along x (paginated) rather than y (scrolled flow) */
  horizontal: boolean
  /** another page exists beyond the trailing / leading edge */
  canForward: boolean
  canBack: boolean
}

/* The section iframe spans the whole flow while the viewport only shows a
   slice of it — the paginator shifts the frame under the viewport as pages
   turn, so content still hanging outside the viewport means another page
   exists in that direction. */
export const sliceGeometry = (frame: SliceRects, host: SliceRects): SliceGeo | null => {
  if (frame.width < 1 || frame.height < 1 || host.width < 1 || host.height < 1) return null
  const visLeft = Math.max(frame.left, host.left)
  const visRight = Math.min(frame.right, host.right)
  const visTop = Math.max(frame.top, host.top)
  const visBottom = Math.min(frame.bottom, host.bottom)
  if (visRight - visLeft < 1 || visBottom - visTop < 1) return null
  const horizontal = frame.width - host.width >= frame.height - host.height
  return {
    frame, visLeft, visRight, visTop, visBottom, horizontal,
    canForward: horizontal ? frame.right > visRight + 1 : frame.bottom > visBottom + 1,
    canBack: horizontal ? frame.left < visLeft - 1 : frame.top < visTop - 1,
  }
}

/** is the pointer in the page-flip band at the leading / trailing page edge? */
export const inTurnZone = (g: SliceGeo, x: number, y: number, dir: 1 | -1): boolean => {
  const span = g.horizontal ? g.visRight - g.visLeft : g.visBottom - g.visTop
  const zone = Math.min(Math.max(span * 0.06, 22), 56)
  return g.horizontal
    ? dir === 1 ? x > g.visRight - zone : x < g.visLeft + zone
    : dir === 1 ? y > g.visBottom - zone : y < g.visTop + zone
}

/** which way an edge-held grip should flip the page (0 = no flip).
    `moved` keeps a grip that was merely grabbed inside the band — and only
    held — from flipping a page it never asked to flip. */
export const turnDirection = (g: SliceGeo, x: number, y: number, moved: boolean): 0 | 1 | -1 => {
  if (!moved) return 0
  if (g.canForward && inTurnZone(g, x, y, 1)) return 1
  if (g.canBack && inTurnZone(g, x, y, -1)) return -1
  return 0
}
