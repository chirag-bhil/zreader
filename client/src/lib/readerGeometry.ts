export interface ReaderViewport {
  width: number
  height: number
}

export interface FixedLayoutFrame {
  width: number
  height: number
}

export function isFixedLayoutRenderer(renderer: unknown): boolean {
  return !!renderer && typeof renderer === 'object' && 'tagName' in renderer
    && (renderer as { tagName?: string }).tagName === 'FOLIATE-FXL'
}

export function fixedLayoutZoom(
  viewport: ReaderViewport,
  frame: FixedLayoutFrame,
  mode: 'fit-page' | 'fit-width' = 'fit-page',
): number {
  if (frame.width <= 0 || frame.height <= 0) return 1
  if (mode === 'fit-width') return Math.max(0.01, viewport.width / frame.width)
  return Math.max(0.01, Math.min(viewport.width / frame.width, viewport.height / frame.height))
}

export function fixedLayoutZoomAttribute(zoom: number): 'fit-page' | `${number}` {
  return zoom === 100 ? 'fit-page' : String(Math.max(0.01, zoom / 100)) as `${number}`
}

export function availableReaderViewport(
  viewport: ReaderViewport,
  topInset: number,
  bottomInset: number,
): ReaderViewport {
  return {
    width: Math.max(0, viewport.width),
    height: Math.max(0, viewport.height - Math.max(0, topInset) - Math.max(0, bottomInset)),
  }
}
