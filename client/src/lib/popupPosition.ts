import { useLayoutEffect, useRef, useState } from 'react'

export interface PopupStyle {
  left: number
  top: number
  transform: string
  visibility: 'visible' | 'hidden'
}

export interface PopupViewport {
  left: number
  top: number
  width: number
  height: number
  bottomInset?: number
}

export interface PopupOptions {
  /** explicit anchor for the "above" placement — defaults to `y` */
  aboveY?: number
  /** which side wins when both fit (default: the lower-half heuristic) */
  prefer?: 'auto' | 'above' | 'below'
  gapAbove?: number
  gapBelow?: number
}

export function getPopupViewport(): PopupViewport {
  const viewport = window.visualViewport
  const bottomInset = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--reader-overlay-bottom'),
  ) || 0
  return viewport
    ? {
        left: viewport.offsetLeft,
        top: viewport.offsetTop,
        width: viewport.width,
        height: viewport.height,
        bottomInset,
      }
    : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight, bottomInset }
}

export function clampPopupPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewport = getPopupViewport(),
  margin = 8,
  options: PopupOptions = {},
): PopupStyle {
  const { aboveY = y, prefer = 'auto', gapAbove = 12, gapBelow = 14 } = options
  const minLeft = viewport.left + width / 2 + margin
  const maxLeft = Math.max(minLeft, viewport.left + viewport.width - width / 2 - margin)
  const left = Math.min(Math.max(x, minLeft), maxLeft)
  const minTop = viewport.top + margin
  const maxTop = Math.max(minTop, viewport.top + viewport.height - (viewport.bottomInset ?? 0) - height - margin)
  // two independent anchors: `y` is what the popup drops BELOW (the point
  // it must not cover from underneath), `aboveY` is what it sits above
  const aboveTop = aboveY - height - gapAbove
  const belowTop = y + gapBelow
  const fitsAbove = aboveTop >= minTop
  const fitsBelow = belowTop <= maxTop
  const above = prefer === 'below' ? !fitsBelow && fitsAbove
    : prefer === 'above' ? fitsAbove || !fitsBelow
      : fitsAbove || y > viewport.top + viewport.height / 2
  const rawTop = above ? aboveTop : belowTop
  const top = Math.min(Math.max(rawTop, minTop), maxTop)
  return { left, top, transform: 'translate(-50%, 0)', visibility: 'visible' }
}

export function usePopupPosition(
  x: number,
  y: number,
  measureKey?: unknown,
  options?: PopupOptions,
): {
  ref: React.RefObject<HTMLDivElement | null>
  style: PopupStyle
} {
  const aboveY = options?.aboveY
  const prefer = options?.prefer ?? 'auto'
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<PopupStyle>({
    left: x,
    top: y,
    transform: 'translate(-50%, 0)',
    visibility: 'hidden',
  })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect()
        setStyle(clampPopupPosition(x, y, rect.width, rect.height, getPopupViewport(), 8, { aboveY, prefer }))
      })
    }
    update()
    window.addEventListener('resize', update)
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', update)
      viewport?.removeEventListener('resize', update)
      viewport?.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [x, y, measureKey, aboveY, prefer])

  return { ref, style }
}
