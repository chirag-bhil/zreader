import { describe, expect, it } from 'vitest'
import { clampPopupPosition, type PopupViewport } from './popupPosition'

const viewport: PopupViewport = { left: 10, top: 20, width: 390, height: 844 }

describe('clampPopupPosition', () => {
  it('keeps a popup inside the horizontal visual viewport', () => {
    const left = clampPopupPosition(0, 200, 200, 120, viewport).left
    const right = clampPopupPosition(500, 200, 200, 120, viewport).left
    expect(left).toBe(118)
    expect(right).toBe(292)
  })

  it('places a lower anchor above the popup', () => {
    const style = clampPopupPosition(200, 780, 200, 160, viewport)
    expect(style.top).toBe(608)
    expect(style.visibility).toBe('visible')
  })

  it('uses visual viewport offsets for the bounds', () => {
    const style = clampPopupPosition(200, 20, 200, 120, viewport)
    expect(style.top).toBe(34)
  })

  it('reserves the mobile reader footer when clamping vertically', () => {
    const style = clampPopupPosition(200, 850, 200, 160, { ...viewport, bottomInset: 64 })
    expect(style.top).toBe(632)
  })

  it('clamps oversized popups to the viewport margin', () => {
    const style = clampPopupPosition(200, 400, 500, 1000, viewport)
    expect(style.left).toBe(268)
    expect(style.top).toBe(28)
  })

  it('drops a "prefer below" popup under its anchor without covering it', () => {
    // annotation editor: highlight spans 700..760, popup 60 tall
    const style = clampPopupPosition(200, 770, 220, 60, viewport, 8, { aboveY: 700, prefer: 'below' })
    expect(style.top).toBe(784)
    expect(style.top).toBeGreaterThan(760)
  })

  it('flips a "prefer below" popup above the anchor when the bottom runs out', () => {
    const style = clampPopupPosition(200, 830, 220, 60, viewport, 8, { aboveY: 800, prefer: 'below' })
    // sits fully above the highlight's top edge (800), not over it
    expect(style.top + 60).toBeLessThanOrEqual(800)
  })

  it('clamps a popup taller than the viewport into the margin', () => {
    const style = clampPopupPosition(200, 837, 220, 600, viewport, 8, { aboveY: 30, prefer: 'below' })
    expect(style.top).toBe(256)
    expect(style.visibility).toBe('visible')
  })
})
