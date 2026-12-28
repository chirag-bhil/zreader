import { useRef } from 'react'
import { haptic } from './haptics'

const LONG_PRESS_MS = 550
const MOVE_TOLERANCE_PX = 10

/** Explicit press-and-hold for touch (long-press a book card / group tile to
 * open its action sheet). The old code relied on the mobile browser
 * synthesizing a `contextmenu` event — unreliable on iOS, with no press
 * feedback and no movement tolerance, so scrolling a grid often fired menus.
 * Usage: spread the returned handlers onto the pressable element alongside
 * the existing onClick/onContextMenu. */
export function useLongPress(onLongPress: () => void) {
  const timer = useRef<number | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)

  const clear = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    start.current = null
  }

  return {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]!
      start.current = { x: t.clientX, y: t.clientY }
      fired.current = false
      timer.current = window.setTimeout(() => {
        timer.current = null
        fired.current = true
        haptic(12)
        onLongPress()
      }, LONG_PRESS_MS)
    },
    onTouchMove: (e: React.TouchEvent) => {
      const s = start.current
      if (!s || timer.current === null) return
      const t = e.touches[0]!
      if (Math.hypot(t.clientX - s.x, t.clientY - s.y) > MOVE_TOLERANCE_PX) clear()
    },
    onTouchEnd: () => {
      // NOTE: do NOT reset `fired` here — the click event follows touchend
      // and must still see it (see wasLongPress). The next touchstart resets
      // it, with a timeout fallback in case no further touch ever comes.
      if (fired.current) {
        window.setTimeout(() => { fired.current = false }, 500)
      }
      clear()
    },
    /** true when the last touch was a consumed long-press — callers can use
     * this in onClick to swallow the tap that follows a long-press */
    wasLongPress: () => fired.current,
  }
}
