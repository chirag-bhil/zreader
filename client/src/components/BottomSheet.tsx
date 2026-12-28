import { useCallback, useEffect, useRef, useState } from 'react'
import { haptic } from '../lib/haptics'
import { usePlatform } from '../hooks/usePlatform'
import { pushBackHandler } from '../lib/backStack'

interface Props {
  open: boolean
  onClose: () => void
  /** partial height as a fraction of the viewport (0.5–0.9); omit for full */
  snapHeight?: number
  title?: string
  /** override the Escape action (e.g. a sub-page step before closing) */
  onEscape?: () => void
  children: React.ReactNode
}

const VELOCITY_THRESHOLD = 0.5
const SNAP_THRESHOLD = 0.2
const FULL_DRAG_PX = 44

/**
 * Universal mobile bottom sheet (port of Readest's Dialog): snap-height
 * partial sheets with a drag handle, swipe-to-dismiss physics, drag-to-full,
 * Android back-key close, safe-area aware. On desktop (>=880px) it renders
 * as a centered modal so the web UI keeps its current feel.
 */
export function BottomSheet({ open, onClose, snapHeight, title, onEscape, children }: Props) {
  const { isMobile } = usePlatform()
  const [dragY, setDragY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [isFull, setIsFull] = useState(false)
  const [viewportHeight, setViewportHeight] = useState<number | null>(null)
  const dragStart = useRef<{ y: number; t: number } | null>(null)
  const dragSpeed = useRef(0)

  // Android hardware back closes the sheet first (consumes the event so the
  // app-level back handler doesn't also fire)
  useEffect(() => {
    if (!open) return
    return pushBackHandler(() => { onClose(); return true })
  }, [open, onClose])

  useEffect(() => {
    if (!open) {
      setViewportHeight(null)
      return
    }
    setViewportHeight(null)
    setDragY(0)
    setIsFull(false)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (onEscape ?? onClose)()
    }
    window.addEventListener('keydown', onKey)

    const visualViewport = window.visualViewport
    if (!isMobile || !visualViewport) {
      return () => window.removeEventListener('keydown', onKey)
    }
    const updateViewportHeight = () => {
      setViewportHeight(Math.round(visualViewport.height))
    }
    updateViewportHeight()
    visualViewport.addEventListener('resize', updateViewportHeight)
    visualViewport.addEventListener('scroll', updateViewportHeight)
    return () => {
      window.removeEventListener('keydown', onKey)
      visualViewport.removeEventListener('resize', updateViewportHeight)
      visualViewport.removeEventListener('scroll', updateViewportHeight)
    }
  }, [isMobile, open, onClose, onEscape])

  const effectiveViewportHeight = viewportHeight ?? window.innerHeight
  const height = viewportHeight != null
    ? `${isFull ? effectiveViewportHeight : snapHeight ? Math.round(effectiveViewportHeight * snapHeight) : effectiveViewportHeight}px`
    : isFull ? '100dvh' : snapHeight ? `${Math.round(snapHeight * 100)}dvh` : '100dvh'

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    // every sheet is draggable: partial sheets pull up to full / down to
    // dismiss; full-height sheets pull down to dismiss
    dragStart.current = { y: e.clientY, t: performance.now() }
    dragSpeed.current = 0
    setDragging(true)
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  }, [])

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const start = dragStart.current
    if (!start || !dragging) return
    const dy = e.clientY - start.y
    const now = performance.now()
    const dt = Math.max(1, now - start.t)
    dragSpeed.current = (e.clientY - start.y) / dt // px per ms
    dragStart.current = { y: e.clientY, t: now }
    // allow pulling up to full height or down to dismiss
    setDragY(dy < 0 ? dy / 2 : dy)
  }, [dragging])

  const onPointerCancel = useCallback(() => {
    // an interrupted gesture (system shade pull, scroll steal) is NOT a
    // completed swipe — reset the drag without dismissing
    setDragging(false)
    dragStart.current = null
    setDragY(0)
  }, [])

  const onPointerUp = useCallback(() => {
    if (!dragging) return
    setDragging(false)
    dragStart.current = null
    const dy = dragY
    const v = dragSpeed.current
    // full-height sheets dismiss with a much smaller pull — reusing the
    // snap-height math here demanded an oversized drag to close them
    const dismissThreshold = isFull
      ? FULL_DRAG_PX * 2
      : (effectiveViewportHeight * (snapHeight ?? 1)) * SNAP_THRESHOLD
    if (dy > dismissThreshold || v > VELOCITY_THRESHOLD) {
      haptic(10)
      onClose()
      return
    }
    if (snapHeight && (dy < -FULL_DRAG_PX || (v < -VELOCITY_THRESHOLD && dy < 0))) {
      setIsFull(true)
    }
    setDragY(0)
  }, [dragging, dragY, effectiveViewportHeight, snapHeight, isFull, onClose])

  if (!open) return null

  const sheetStyle: React.CSSProperties = {
    height,
    transform: dragging ? `translateY(${dragY}px)` : undefined,
    transition: dragging ? 'none' : 'transform .22s var(--ease-out)',
  }

  if (!isMobile) {
    // desktop: centered modal, unchanged look
    return (
      <div className="sheet-backdrop sheet-backdrop-desktop" onMouseDown={onClose}>
        <div
          className="bottom-sheet-modal"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onMouseDown={e => e.stopPropagation()}
        >
          {title && <div className="bottom-sheet-modal-title">{title}</div>}
          {children}
        </div>
      </div>
    )
  }

  return (
    <div className="sheet-backdrop" onMouseDown={onClose}>
      <div
        className={`bottom-sheet${isFull ? ' is-full' : ''}`}
        style={sheetStyle}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={e => e.stopPropagation()}
      >
        <div
          className="sheet-drag-handle"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        />
        {title && (
          <div className="bottom-sheet-title">{title}</div>
        )}
        <div className="bottom-sheet-body">{children}</div>
      </div>
    </div>
  )
}
