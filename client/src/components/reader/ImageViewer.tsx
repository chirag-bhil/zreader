import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, Maximize, Minus, Plus, X } from 'lucide-react'
import type { SectionImage } from '../../lib/media'

interface ImageViewerProps {
  images: SectionImage[]
  index: number
  onClose: () => void
  onIndexChange: (index: number) => void
}

const MIN_SCALE = 0.5
const BASE_MAX_SCALE = 8
const ZOOM_STEP = 0.1

// keep the point under the cursor/finger fixed while the scale changes —
// the image scales about its center, so the translation absorbs the delta
const zoomedOffset = (
  ax: number,
  ay: number,
  cur: number,
  next: number,
  pos: { x: number; y: number },
) => ({
  x: ax - (ax - pos.x) * (next / cur),
  y: ay - (ay - pos.y) * (next / cur),
})

const extFromMime = (type: string) => {
  const sub = (type.split('/')[1] ?? 'png').split('+')[0]
  return sub === 'jpeg' ? 'jpg' : sub || 'png'
}

const mimeFromDataUrl = (src: string) => /^data:([^;,]+)/.exec(src)?.[1] ?? ''

interface TouchPoint {
  clientX: number
  clientY: number
}

const touchDistance = (t: { length: number; [i: number]: TouchPoint }) =>
  t.length >= 2 ? Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) : 0

export function ImageViewer({ images, index, onClose, onIndexChange }: ImageViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const wasDragging = useRef(false)
  const dragStart = useRef({ x: 0, y: 0 })
  const pinchDist = useRef<number | null>(null)
  const zoomLabelTimer = useRef<number | null>(null)

  const image = images[index]
  const src = image?.src ?? null

  const [scale, setScale] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [showChrome, setShowChrome] = useState(true)
  const [showZoomLabel, setShowZoomLabel] = useState(true)
  // fit size of the image in CSS px + the scale at which it shows its own
  // device pixels — zoom is a layout resize (always sharp), pan a transform
  const [fit, setFit] = useState<{ w: number; h: number; pp: number } | null>(null)
  const [loadError, setLoadError] = useState(false)

  const maxScale = fit ? Math.max(BASE_MAX_SCALE, fit.pp * 2) : BASE_MAX_SCALE

  const hideZoomLabelAfterDelay = useCallback(() => {
    setShowZoomLabel(true)
    if (zoomLabelTimer.current) window.clearTimeout(zoomLabelTimer.current)
    zoomLabelTimer.current = window.setTimeout(() => setShowZoomLabel(false), 2000)
  }, [])

  const measureFit = useCallback(() => {
    const img = imageRef.current
    const box = containerRef.current
    if (!img?.naturalWidth || !img.naturalHeight || !box?.clientWidth || !box.clientHeight) return
    // shrink to the container, never upscale (the pre-zoom CSS fit)
    const ratio = Math.min(1, box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight)
    const w = img.naturalWidth * ratio
    const dpr = window.devicePixelRatio || 1
    setFit({ w, h: img.naturalHeight * ratio, pp: img.naturalWidth / (w * dpr) })
  }, [])

  // each image starts at fit: a fresh load or a resize re-measures
  useEffect(() => {
    setFit(null)
    setScale(1)
    setPos({ x: 0, y: 0 })
    setLoadError(false)
    measureFit()
    window.addEventListener('resize', measureFit)
    return () => window.removeEventListener('resize', measureFit)
  }, [src, measureFit])

  useEffect(() => {
    containerRef.current?.focus()
    hideZoomLabelAfterDelay()
    return () => {
      if (zoomLabelTimer.current) window.clearTimeout(zoomLabelTimer.current)
    }
  }, [hideZoomLabelAfterDelay])

  const clamp = (s: number) => Math.min(Math.max(s, MIN_SCALE), maxScale)

  const applyZoom = (ax: number, ay: number, next: number) => {
    const target = clamp(next)
    if (target === scale) return
    setPos(p => zoomedOffset(ax, ay, scale, target, p))
    setScale(target)
    hideZoomLabelAfterDelay()
  }

  const resetZoom = () => {
    setScale(1)
    setPos({ x: 0, y: 0 })
    hideZoomLabelAfterDelay()
  }

  const step = (dir: -1 | 1) => {
    const next = index + dir
    if (next < 0 || next >= images.length) return
    onIndexChange(next)
  }

  // ctrl+wheel must be a native non-passive listener — React's root wheel
  // handler is passive, so preventDefault there is ignored (page zoom leaks in)
  useEffect(() => {
    const box = containerRef.current
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const rect = box.getBoundingClientRect()
      applyZoom(
        e.clientX - rect.left - rect.width / 2,
        e.clientY - rect.top - rect.height / 2,
        scale + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP),
      )
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  })

  // the viewer owns the keyboard while open (capture phase, RsvpOverlay
  // pattern): every key except Space is swallowed so reader shortcuts can't
  // fire behind it. Space stays global for the TTS pause control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('button, a')) return // focused controls keep native keys
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key === 'ArrowLeft') {
        step(-1)
        return
      }
      if (e.key === 'ArrowRight') {
        step(1)
        return
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+') applyZoom(0, 0, scale + ZOOM_STEP)
        else if (e.key === '-' || e.key === '_') applyZoom(0, 0, scale - ZOOM_STEP)
        else if (e.key === '0') resetZoom()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const onMouseDown = (e: React.MouseEvent) => {
    if (scale <= 1) return
    e.preventDefault()
    e.stopPropagation()
    wasDragging.current = false
    dragStart.current = { x: e.clientX - pos.x, y: e.clientY - pos.y }
    setIsDragging(true)
  }

  useEffect(() => {
    if (!isDragging) return
    const move = (e: MouseEvent) => {
      wasDragging.current = true
      setPos({ x: e.clientX - dragStart.current.x, y: e.clientY - dragStart.current.y })
    }
    const up = () => setIsDragging(false)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
  }, [isDragging])

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      wasDragging.current = true // a pinch is not a tap
      pinchDist.current = touchDistance(e.touches)
      setIsDragging(false)
      return
    }
    if (e.touches.length !== 1) return
    const t = e.touches[0]
    if (scale > 1) {
      dragStart.current = { x: t.clientX - pos.x, y: t.clientY - pos.y }
      setIsDragging(true)
    } else {
      dragStart.current = { x: t.clientX, y: t.clientY }
    }
  }

  const onTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchDist.current) {
      const rect = containerRef.current?.getBoundingClientRect()
      const d = touchDistance(e.touches)
      if (rect && d > 0) {
        const ratio = d / pinchDist.current
        pinchDist.current = d
        const t = e.touches[0]
        const u = e.touches[1]
        applyZoom(
          (t.clientX + u.clientX) / 2 - rect.left - rect.width / 2,
          (t.clientY + u.clientY) / 2 - rect.top - rect.height / 2,
          scale * ratio,
        )
      }
      return
    }
    if (e.touches.length !== 1) return
    const t = e.touches[0]
    if (scale > 1 && isDragging) {
      wasDragging.current = true
      setPos({ x: t.clientX - dragStart.current.x, y: t.clientY - dragStart.current.y })
    } else if (Math.hypot(t.clientX - dragStart.current.x, t.clientY - dragStart.current.y) > 10) {
      wasDragging.current = true // a swipe is not a tap
    }
  }

  const onTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      pinchDist.current = null
      setIsDragging(false)
    } else if (e.touches.length === 1) {
      pinchDist.current = null
      const t = e.touches[0]
      if (scale > 1) dragStart.current = { x: t.clientX - pos.x, y: t.clientY - pos.y }
    }
  }

  const onContainerClick = () => {
    if (wasDragging.current) {
      wasDragging.current = false
      return
    }
    onClose()
  }

  const onImageClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (wasDragging.current) {
      wasDragging.current = false
      return
    }
    setShowChrome(v => !v)
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (scale !== 1) {
      resetZoom()
      return
    }
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    // zoom to the image's native resolution when that magnifies, else 2×
    applyZoom(
      e.clientX - rect.left - rect.width / 2,
      e.clientY - rect.top - rect.height / 2,
      fit && fit.pp > 1 ? fit.pp : 2,
    )
  }

  const saveImage = async () => {
    if (!src) return
    let blob: Blob | null = null
    try {
      blob = await (await fetch(src)).blob()
    } catch {
      blob = null
    }
    const type = blob?.type || mimeFromDataUrl(src) || 'image/png'
    const name = `image.${extFromMime(type)}`
    if (blob) {
      try {
        const file = new File([blob], name, { type })
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file] })
          return
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
        // otherwise fall through to a plain download
      }
    }
    const href = blob ? URL.createObjectURL(blob) : src
    const a = document.createElement('a')
    a.href = href
    a.download = name
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
    if (blob) window.setTimeout(() => URL.revokeObjectURL(href), 4000)
  }

  if (!image || !src) return null

  const zoomPercent = Math.round(scale / (fit?.pp ?? 1) * 100)
  const atStart = index <= 0
  const atEnd = index >= images.length - 1
  const imgStyle: React.CSSProperties = fit
    ? {
        width: fit.w * scale,
        height: fit.h * scale,
        maxWidth: 'none',
        maxHeight: 'none',
        flexShrink: 0,
        transform: `translate(${pos.x}px, ${pos.y}px)`,
        cursor: scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default',
      }
    : {}

  return (
    <div
      ref={containerRef}
      className="media-viewer"
      tabIndex={-1}
      onClick={onContainerClick}
      onContextMenu={e => e.preventDefault()}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      <img
        ref={imageRef}
        className="media-img"
        src={src}
        alt={image.alt}
        draggable={false}
        style={imgStyle}
        onLoad={measureFit}
        onError={() => setLoadError(true)}
        onMouseDown={onMouseDown}
        onClick={onImageClick}
        onDoubleClick={onDoubleClick}
      />
      {loadError && <div className="media-error" role="alert">Couldn&apos;t load this image</div>}
      {showChrome && image.alt && (
        <div className="media-caption" dir="auto">{image.alt}</div>
      )}
      {showChrome && images.length > 1 && (
        <>
          <button
            className={`media-nav media-nav-prev${atStart ? ' is-disabled' : ''}`}
            onClick={e => { e.stopPropagation(); step(-1) }}
            title="Previous image"
            aria-label="Previous image"
          >
            <ChevronLeft size={26} strokeWidth={2} />
          </button>
          <button
            className={`media-nav media-nav-next${atEnd ? ' is-disabled' : ''}`}
            onClick={e => { e.stopPropagation(); step(1) }}
            title="Next image"
            aria-label="Next image"
          >
            <ChevronRight size={26} strokeWidth={2} />
          </button>
        </>
      )}
      <div className="media-toolbar" onClick={e => e.stopPropagation()}>
        <button className="media-btn" onClick={onClose} title="Close (Esc)" aria-label="Close">
          <X size={20} />
        </button>
        <button className="media-btn" onClick={saveImage} title="Save image" aria-label="Save image">
          <Download size={19} />
        </button>
        <button
          className="media-btn"
          onClick={() => applyZoom(0, 0, scale + ZOOM_STEP)}
          title="Zoom in"
          aria-label="Zoom in"
        >
          <Plus size={20} />
        </button>
        <button
          className="media-btn"
          onClick={() => applyZoom(0, 0, scale - ZOOM_STEP)}
          title="Zoom out"
          aria-label="Zoom out"
        >
          <Minus size={20} />
        </button>
        <button
          className="media-btn"
          onClick={resetZoom}
          title="Fit to screen"
          aria-label="Fit to screen"
        >
          <Maximize size={18} />
        </button>
      </div>
      <div className={`media-zoom-badge${showZoomLabel ? '' : ' hidden'}`}>
        {zoomPercent}%
      </div>
    </div>
  )
}
