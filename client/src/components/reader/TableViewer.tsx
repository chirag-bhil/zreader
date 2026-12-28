import { useEffect, useRef, useState } from 'react'
import { Maximize, Minus, Plus, X } from 'lucide-react'

interface TableViewerProps {
  html: string
  onClose: () => void
}

const MIN_SCALE = 0.5
const MAX_SCALE = 4
const ZOOM_STEP = 0.1

// The table is injected as static HTML (CSP blocks inline handlers) and
// zoomed with the CSS `zoom` property: layout-affecting, so text stays
// sharp and the surrounding scroll box gets real scrollbars/touch panning
// at every scale (Readest's transform scale needs drag-pan for that).
export function TableViewer({ html, onClose }: TableViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const zoomLabelTimer = useRef<number | null>(null)
  const [scale, setScale] = useState(1)
  const [showZoomLabel, setShowZoomLabel] = useState(true)

  const hideZoomLabelAfterDelay = () => {
    setShowZoomLabel(true)
    if (zoomLabelTimer.current) window.clearTimeout(zoomLabelTimer.current)
    zoomLabelTimer.current = window.setTimeout(() => setShowZoomLabel(false), 2000)
  }
  const zoomIn = () => {
    setScale(s => Math.min(s + ZOOM_STEP, MAX_SCALE))
    hideZoomLabelAfterDelay()
  }
  const zoomOut = () => {
    setScale(s => Math.max(s - ZOOM_STEP, MIN_SCALE))
    hideZoomLabelAfterDelay()
  }
  const resetZoom = () => {
    setScale(1)
    hideZoomLabelAfterDelay()
  }

  useEffect(() => {
    containerRef.current?.focus()
    hideZoomLabelAfterDelay()
    const box = containerRef.current
    // native non-passive wheel: React's root wheel handler is passive, so
    // its preventDefault would be ignored and ctrl+wheel page-zoom leaks in
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      setScale(s => Math.min(Math.max(s + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP), MIN_SCALE), MAX_SCALE))
      hideZoomLabelAfterDelay()
    }
    box?.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      box?.removeEventListener('wheel', onWheel)
      if (zoomLabelTimer.current) window.clearTimeout(zoomLabelTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // same keyboard ownership as the image viewer: swallow everything but
  // Space (the global TTS pause) and keys destined for focused controls
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('button, a')) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+') zoomIn()
        else if (e.key === '-' || e.key === '_') zoomOut()
        else if (e.key === '0') resetZoom()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const pct = Math.round(scale * 100 / 5) * 5

  return (
    <div
      ref={containerRef}
      className="media-viewer table-viewer"
      tabIndex={-1}
      onClick={onClose}
      onContextMenu={e => e.preventDefault()}
    >
      <div className="table-scroll" onClick={e => e.stopPropagation()}>
        <div
          className="table-content"
          style={{ zoom: scale }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
      <div className="media-toolbar" onClick={e => e.stopPropagation()}>
        <button className="media-btn" onClick={onClose} title="Close (Esc)" aria-label="Close">
          <X size={20} />
        </button>
        <button className="media-btn" onClick={zoomIn} title="Zoom in" aria-label="Zoom in">
          <Plus size={20} />
        </button>
        <button className="media-btn" onClick={zoomOut} title="Zoom out" aria-label="Zoom out">
          <Minus size={20} />
        </button>
        <button className="media-btn" onClick={resetZoom} title="Reset zoom" aria-label="Reset zoom">
          <Maximize size={18} />
        </button>
      </div>
      <div className={`media-zoom-badge${showZoomLabel ? '' : ' hidden'}`}>{pct}%</div>
    </div>
  )
}
