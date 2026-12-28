import { describe, expect, it } from 'vitest'
import {
  availableReaderViewport,
  fixedLayoutZoom,
  fixedLayoutZoomAttribute,
  isFixedLayoutRenderer,
} from './readerGeometry'

describe('reader geometry', () => {
  it('detects the fixed-layout renderer without assuming paginator APIs', () => {
    const fixed = { tagName: 'FOLIATE-FXL' }
    expect(isFixedLayoutRenderer(fixed)).toBe(true)
    expect('setStyles' in fixed).toBe(false)
    expect(isFixedLayoutRenderer({ tagName: 'FOLIATE-PAGINATOR' })).toBe(false)
    expect(isFixedLayoutRenderer(null)).toBe(false)
  })

  it('calculates fit-page and fit-width scales', () => {
    expect(fixedLayoutZoom({ width: 390, height: 700 }, { width: 1000, height: 1400 })).toBe(0.39)
    expect(fixedLayoutZoom({ width: 390, height: 700 }, { width: 1000, height: 1400 }, 'fit-width')).toBe(0.39)
    expect(fixedLayoutZoom({ width: 390, height: 700 }, { width: 1000, height: 400 })).toBe(0.39)
  })

  it('subtracts chrome insets without producing negative viewport sizes', () => {
    expect(availableReaderViewport({ width: 390, height: 844 }, 56, 64)).toEqual({ width: 390, height: 724 })
    expect(availableReaderViewport({ width: 390, height: 40 }, 56, 64)).toEqual({ width: 390, height: 0 })
  })

  it('maps the default zoom to fit-page and clamps custom zoom', () => {
    expect(fixedLayoutZoomAttribute(100)).toBe('fit-page')
    expect(fixedLayoutZoomAttribute(125)).toBe('1.25')
    expect(fixedLayoutZoomAttribute(0)).toBe('0.01')
  })
})
