import { describe, expect, it } from 'vitest'
import { HIGHLIGHT_COLORS, getHighlightColorList, highlightColorHex } from './annotations'

describe('highlightColorHex', () => {
  it('resolves the six default keys to their palette hexes', () => {
    for (const [key, hex] of Object.entries(HIGHLIGHT_COLORS)) {
      expect(highlightColorHex(key)).toBe(hex)
    }
  })

  it('passes custom 6-digit hex values through unchanged', () => {
    expect(highlightColorHex('#ff8800')).toBe('#ff8800')
    expect(highlightColorHex('#ABCDEF')).toBe('#ABCDEF')
  })

  it('falls back to yellow for null, empty, unknown keys and malformed hex', () => {
    expect(highlightColorHex(null)).toBe('#f7c948')
    expect(highlightColorHex('')).toBe('#f7c948')
    expect(highlightColorHex('chartreuse')).toBe('#f7c948')
    expect(highlightColorHex('#abc')).toBe('#f7c948')
    expect(highlightColorHex('rgba(1,2,3,0.5)')).toBe('#f7c948')
  })
})

describe('getHighlightColorList', () => {
  it('returns just the defaults with no customs', () => {
    expect(getHighlightColorList([])).toEqual(Object.keys(HIGHLIGHT_COLORS))
  })

  it('appends valid custom hexes after the defaults', () => {
    const list = getHighlightColorList([{ hex: '#ff8800', label: 'Coral' }])
    expect(list[list.length - 1]).toBe('#ff8800')
    expect(list.length).toBe(Object.keys(HIGHLIGHT_COLORS).length + 1)
  })

  it('filters out malformed custom hexes and normalizes case', () => {
    const list = getHighlightColorList([
      { hex: '#ABCDEF', label: 'ok' },
      { hex: 'not-a-color', label: 'bad' },
      { hex: '#123', label: 'short' },
    ])
    expect(list).toContain('#abcdef')
    expect(list).not.toContain('not-a-color')
  })
})
