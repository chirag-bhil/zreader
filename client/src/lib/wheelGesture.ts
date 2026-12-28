// Wheel-to-page-flip gesture detection (Readest wheelGesture.ts port).
//
// In paginated mode a wheel event flips the page. Touch surfaces (Magic
// Mouse, trackpads) emit a long stream of tiny, low-magnitude wheel events
// for one physical gesture plus an inertial "momentum" tail — without
// filtering, every event would turn a page. The detector accumulates wheel
// travel and only flips once the accumulated distance crosses a
// deliberate-intent threshold, then swallows the rest of the stream until
// the wheel goes idle, so one gesture flips exactly one page.

export interface WheelSample {
  deltaX: number
  deltaY: number
  /** WheelEvent.deltaMode: 0 = pixel, 1 = line, 2 = page. */
  deltaMode: number
  /** Monotonic timestamp in milliseconds. */
  timeStamp: number
}

export interface WheelFlipResult {
  deltaX: number
  deltaY: number
}

const DEFAULT_THRESHOLD = 30
const DEFAULT_IDLE_RESET_MS = 200
const DEFAULT_LINE_HEIGHT = 40
const DEFAULT_PAGE_HEIGHT = 800

export const createWheelDetector = (options: {
  threshold?: number
  idleResetMs?: number
  lineHeight?: number
  pageHeight?: number
} = {}) => {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD
  const idleResetMs = options.idleResetMs ?? DEFAULT_IDLE_RESET_MS
  const lineHeight = options.lineHeight ?? DEFAULT_LINE_HEIGHT
  const pageHeight = options.pageHeight ?? DEFAULT_PAGE_HEIGHT

  let accumX = 0
  let accumY = 0
  let lastTime = -Infinity
  let flipped = false

  const normalize = (delta: number, mode: number) =>
    mode === 1 ? delta * lineHeight : mode === 2 ? delta * pageHeight : delta

  const feed = (sample: WheelSample): WheelFlipResult | null => {
    // A gap longer than idleResetMs means the previous gesture (including
    // its momentum tail) has ended — start a fresh gesture.
    if (sample.timeStamp - lastTime > idleResetMs) {
      accumX = 0
      accumY = 0
      flipped = false
    }
    lastTime = sample.timeStamp
    if (flipped) return null // swallow the momentum tail

    accumX += normalize(sample.deltaX, sample.deltaMode)
    accumY += normalize(sample.deltaY, sample.deltaMode)
    if (Math.abs(accumX) < threshold && Math.abs(accumY) < threshold) return null

    flipped = true
    // Resolve to the dominant axis so cross-axis noise can't flip the wrong
    // direction.
    return Math.abs(accumX) > Math.abs(accumY)
      ? { deltaX: accumX, deltaY: 0 }
      : { deltaX: 0, deltaY: accumY }
  }

  const reset = () => {
    accumX = 0
    accumY = 0
    lastTime = -Infinity
    flipped = false
  }

  return { feed, reset }
}
