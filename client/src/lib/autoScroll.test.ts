import { describe, expect, it } from 'vitest'
import { scrollRendererBy } from './autoScroll'

describe('auto-scroll renderer adapter', () => {
  it('feeds a single diagonal scroll (the renderer consumes one axis)', () => {
    const calls: [number, number][] = []
    expect(scrollRendererBy({ scrollBy: (dx, dy) => calls.push([dx, dy]) }, 12)).toBe(true)
    expect(calls).toEqual([[12, 12]])
  })

  it('reports failure when the renderer throws', () => {
    const scrollBy = () => { throw new Error('between teardown and reload') }
    expect(scrollRendererBy({ scrollBy }, 12)).toBe(false)
  })

  it('ignores invalid or non-forward distances', () => {
    const scrollBy = () => { throw new Error('should not be called') }
    expect(scrollRendererBy({ scrollBy }, 0)).toBe(false)
    expect(scrollRendererBy({ scrollBy }, Number.NaN)).toBe(false)
  })
})
