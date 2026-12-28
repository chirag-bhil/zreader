import { describe, expect, it } from 'vitest'
import { inTurnZone, sliceGeometry, turnDirection, type SliceGeo, type SliceRects } from './turnZones'

const rect = (left: number, top: number, width: number, height: number): SliceRects => ({
  left, top, width, height, right: left + width, bottom: top + height,
})

/* the measured shapes from the real reader: a paginated spread is a frame
   about twice as wide as the window; a scrolled section is a frame several
   screens tall */
const spread = (left: number): SliceGeo => sliceGeometry(
  rect(left, 48, 2488, 661), rect(0, 0, 1280, 900))!
const scrolled = (scroll: number): SliceGeo => sliceGeometry(
  rect(0, 48 - scroll, 1280, 4000), rect(0, 0, 1280, 900))!

describe('sliceGeometry', () => {
  it('tracks which pages exist around the visible slice', () => {
    const first = spread(0)
    expect(first.horizontal).toBe(true)
    expect(first.canForward).toBe(true)
    expect(first.canBack).toBe(false)
    expect(first.visLeft).toBe(0)
    expect(first.visRight).toBe(1280)
  })

  it('reports no forward page at the last spread and a back page', () => {
    const last = spread(-1226)
    expect(last.canForward).toBe(false)
    expect(last.canBack).toBe(true)
  })

  it('uses the vertical axis when the frame is taller than the viewport', () => {
    const g = scrolled(0)
    expect(g.horizontal).toBe(false)
    expect(g.canForward).toBe(true)
    expect(g.canBack).toBe(false)
    const mid = scrolled(1000)
    expect(mid.canForward).toBe(true)
    expect(mid.canBack).toBe(true)
    expect(scrolled(3147).canForward).toBe(false)
  })

  it('bails out when frame and viewport do not overlap or have no size', () => {
    expect(sliceGeometry(rect(0, 0, 0, 0), rect(0, 0, 1280, 900))).toBeNull()
    expect(sliceGeometry(rect(0, 0, 1200, 800), rect(0, 0, 0, 900))).toBeNull()
    expect(sliceGeometry(rect(0, 0, 1200, 800), rect(0, 2000, 1280, 900))).toBeNull()
  })
})

describe('inTurnZone', () => {
  it('matches a band at the trailing edge and the leading edge', () => {
    const g = spread(-1244)
    expect(inTurnZone(g, g.visRight - 10, 400, 1)).toBe(true)
    expect(inTurnZone(g, g.visLeft + 10, 400, -1)).toBe(true)
  })

  it('leaves the middle of the spread alone', () => {
    const g = spread(-1244)
    expect(inTurnZone(g, 640, 400, 1)).toBe(false)
    expect(inTurnZone(g, 640, 400, -1)).toBe(false)
  })

  it('keeps the band between 22 and 56 px', () => {
    // a phone-sized spread: 6% of 412 is under the 22px floor
    const phone = sliceGeometry(rect(-400, 48, 812, 661), rect(0, 0, 412, 900))!
    expect(inTurnZone(phone, phone.visRight - 24, 400, 1)).toBe(true)
    expect(inTurnZone(phone, phone.visRight - 25, 400, 1)).toBe(false)
    // a desktop spread: 6% of 1244 is over the 56px ceiling
    const desk = spread(-1244)
    expect(inTurnZone(desk, desk.visRight - 55, 400, 1)).toBe(true)
    expect(inTurnZone(desk, desk.visRight - 57, 400, 1)).toBe(false)
  })

  it('works along y for scrolled flow', () => {
    const g = scrolled(1000)
    expect(inTurnZone(g, 400, g.visBottom - 10, 1)).toBe(true)
    expect(inTurnZone(g, 400, g.visTop + 10, -1)).toBe(true)
    expect(inTurnZone(g, 400, 500, 1)).toBe(false)
    expect(inTurnZone(g, 400, 400, -1)).toBe(false)
  })
})

describe('turnDirection', () => {
  it('turns forward when an edge-held grip reaches the trailing band', () => {
    expect(turnDirection(spread(0), 1270, 400, true)).toBe(1)
  })

  it('turns back at the leading band when a previous page exists', () => {
    expect(turnDirection(spread(-1226), 6, 400, true)).toBe(-1)
  })

  it('never turns past the first or the last page', () => {
    expect(turnDirection(spread(0), 6, 400, true)).toBe(0)
    expect(turnDirection(spread(-1226), 1270, 400, true)).toBe(0)
  })

  it('does not turn when the grip was grabbed inside the band but never moved', () => {
    expect(turnDirection(spread(0), 1270, 400, false)).toBe(0)
  })

  it('prefers the forward turn when both bands match (tiny viewports)', () => {
    const g = sliceGeometry(rect(-100, 48, 300, 661), rect(0, 0, 80, 900))!
    expect(turnDirection(g, 70, 400, true)).toBe(1)
  })
})
