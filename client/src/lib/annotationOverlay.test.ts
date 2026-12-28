import { describe, expect, it } from 'vitest'
import { planAnnotationOverlaySync, type DrawnAnnotation } from './annotationOverlay'

const drawn = (overrides: Partial<DrawnAnnotation> = {}): DrawnAnnotation => ({
  id: 'a1', cfi: 'cfi-1', type: 'highlight', signature: 'old', ...overrides,
})

const desired = (overrides: Partial<{ id: string; cfi: string; kind: 'highlight' | 'underline'; signature: string }> = {}) => ({
  id: 'a1', cfi: 'cfi-1', kind: 'highlight' as const, signature: 'old', ...overrides,
})

describe('planAnnotationOverlaySync', () => {
  it('adds annotations that are not drawn', () => {
    const plan = planAnnotationOverlaySync([], [desired()])
    expect(plan.add).toHaveLength(1)
    expect(plan.remove).toHaveLength(0)
    expect(plan.keep).toHaveLength(0)
  })

  it('keeps an unchanged annotation', () => {
    const plan = planAnnotationOverlaySync([drawn()], [desired()])
    expect(plan.keep).toHaveLength(1)
    expect(plan.add).toHaveLength(0)
    expect(plan.remove).toHaveLength(0)
  })

  it('replaces an annotation when its kind or visual signature changes', () => {
    const plan = planAnnotationOverlaySync(
      [drawn({ type: 'highlight', signature: 'before' })],
      [desired({ kind: 'underline', signature: 'after' })],
    )
    expect(plan.remove).toEqual([drawn({ type: 'highlight', signature: 'before' })])
    expect(plan.add).toHaveLength(1)
  })

  it('removes annotations no longer desired', () => {
    const plan = planAnnotationOverlaySync([drawn()], [])
    expect(plan.remove).toEqual([drawn()])
    expect(plan.add).toHaveLength(0)
    expect(plan.keep).toHaveLength(0)
  })
})
