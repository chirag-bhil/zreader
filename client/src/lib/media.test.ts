import { describe, expect, it, vi } from 'vitest'
import {
  classifyMediaFit,
  collectSectionImages,
  detectMediaTarget,
  intersectRects,
  rectFillsViewport,
  rectTappable,
  visibleViewportRect,
} from './media'

const doc = (html: string): Document => new DOMParser().parseFromString(html, 'text/html')
const el = (html: string): Element => doc(html).body.firstElementChild!

describe('detectMediaTarget', () => {
  it('detects an img with its src and alt', () => {
    const img = el('<img src="https://x/y.png" alt=" a picture ">') as HTMLImageElement
    const media = detectMediaTarget(img)
    expect(media).toMatchObject({ kind: 'image', src: 'https://x/y.png', alt: 'a picture' })
    expect(media?.el).toBe(img)
  })

  it('detects an img clicked as the event target', () => {
    const d = doc('<body><img src="https://x/y.png"></body>')
    expect(detectMediaTarget(d.querySelector('img'))).toMatchObject({ kind: 'image' })
    expect(detectMediaTarget(d.querySelector('body'))).toBeNull()
    expect(detectMediaTarget(null)).toBeNull()
    expect(detectMediaTarget({} as EventTarget)).toBeNull()
  })

  it('skips images the book marks as non-enlargeable', () => {
    expect(detectMediaTarget(el('<img src="https://x/y.png" zy-enlarge-src="none">'))).toBeNull()
    expect(detectMediaTarget(el('<img src="https://x/y.png" zy-footnote>'))).toBeNull()
  })

  it('detects svg-wrapped images via href or xlink:href', () => {
    const svg = el('<svg><image href="https://x/a.svg#p1"/></svg>')
    expect(detectMediaTarget(svg.querySelector('image'))).toMatchObject({
      kind: 'image',
      src: 'https://x/a.svg#p1',
    })
    const xlink = el(
      '<svg xmlns:xlink="http://www.w3.org/1999/xlink">'
      + '<image xlink:href="https://x/b.png"/></svg>',
    )
    expect(detectMediaTarget(xlink.querySelector('image'))).toMatchObject({
      kind: 'image',
      src: 'https://x/b.png',
    })
  })

  it('reads the svg <title> as the caption', () => {
    const svg = el('<svg><title> Map of the isles </title><image href="https://x/m.png"/></svg>')
    expect(detectMediaTarget(svg.querySelector('image'))).toMatchObject({
      kind: 'image',
      alt: 'Map of the isles',
    })
  })

  it('ignores decorative svgs without an image', () => {
    const svg = el('<svg><path d="M0 0"/></svg>')
    expect(detectMediaTarget(svg.querySelector('path'))).toBeNull()
    expect(detectMediaTarget(svg)).toBeNull()
  })

  it('detects a table from a cell or the table itself', () => {
    const d = doc('<table><tr><td><span>cell</span></td></tr></table>')
    const media = detectMediaTarget(d.querySelector('span'))
    expect(media?.kind).toBe('table')
    expect(media?.el).toBe(d.querySelector('table'))
    expect(media && 'html' in media && media.html).toContain('<td><span>cell</span></td>')
    expect(detectMediaTarget(d.querySelector('table'))?.kind).toBe('table')
  })

  it('prefers an img over its surrounding table', () => {
    const d = doc('<table><tr><td><img src="https://x/c.png"></td></tr></table>')
    expect(detectMediaTarget(d.querySelector('img'))).toMatchObject({ kind: 'image' })
  })
})

describe('visibleViewportRect', () => {
  const frame = { left: 0, top: 0, width: 1000, height: 800 }

  it('returns the frame when it is fully visible', () => {
    expect(visibleViewportRect(frame, 1000, 800)).toEqual(frame)
  })

  it('clamps a frame scrolled off the left/top edge', () => {
    expect(visibleViewportRect({ ...frame, left: -300, top: -200 }, 1000, 800)).toEqual({
      left: 300, top: 200, width: 700, height: 600,
    })
  })

  it('clamps to the window when the frame is wider than it', () => {
    const r = visibleViewportRect({ left: -5000, top: 0, width: 30000, height: 800 }, 1000, 800)
    expect(r).toEqual({ left: 5000, top: 0, width: 1000, height: 800 })
  })

  it('returns null when the frame is entirely off-screen', () => {
    expect(visibleViewportRect({ ...frame, left: -2000 }, 1000, 800)).toBeNull()
    expect(visibleViewportRect({ ...frame, top: -900 }, 1000, 800)).toBeNull()
  })
})

describe('intersectRects', () => {
  it('intersects overlapping rects', () => {
    expect(
      intersectRects({ left: 0, top: 0, width: 100, height: 100 }, { left: 50, top: 60, width: 100, height: 100 }),
    ).toEqual({ left: 50, top: 60, width: 50, height: 40 })
  })

  it('keeps a rect fully inside another unchanged', () => {
    expect(
      intersectRects({ left: 0, top: 0, width: 200, height: 200 }, { left: 10, top: 10, width: 50, height: 50 }),
    ).toEqual({ left: 10, top: 10, width: 50, height: 50 })
  })

  it('returns null for disjoint rects', () => {
    expect(
      intersectRects({ left: 0, top: 0, width: 10, height: 10 }, { left: 20, top: 20, width: 10, height: 10 }),
    ).toBeNull()
  })
})

describe('rectTappable / rectFillsViewport', () => {
  const viewport = { left: 0, top: 0, width: 800, height: 600 }

  it('rejects missing or sub-40px media as tappable', () => {
    expect(rectTappable(null)).toBe(false)
    expect(rectTappable({ left: 0, top: 0, width: 39, height: 100 })).toBe(false)
    expect(rectTappable({ left: 0, top: 0, width: 100, height: 39 })).toBe(false)
    expect(rectTappable({ left: 0, top: 0, width: 40, height: 40 })).toBe(true)
  })

  it('treats ≥50% of the visible viewport as page-filling', () => {
    expect(rectFillsViewport({ left: 0, top: 0, width: 800, height: 600 }, viewport)).toBe(true)
    expect(rectFillsViewport({ left: 0, top: 0, width: 800, height: 300 }, viewport)).toBe(true)
    expect(rectFillsViewport({ left: 0, top: 0, width: 800, height: 299 }, viewport)).toBe(false)
    expect(rectFillsViewport({ left: 0, top: 0, width: 200, height: 150 }, viewport)).toBe(false)
    expect(rectFillsViewport(null, viewport)).toBe(false)
  })
})

describe('classifyMediaFit', () => {
  it('is unknown outside a section frame (no frameElement)', () => {
    expect(classifyMediaFit(el('<img src="https://x/y.png">'), document)).toBe('unknown')
  })
})

describe('collectSectionImages', () => {
  it('collects imgs and svg images in document order with alt and cfi', () => {
    const d = doc(`
      <body>
        <p>text</p>
        <img src="https://x/1.png" alt=" first ">
        <svg><title>Plate</title><image href="https://x/2.svg"/></svg>
        <img src="https://x/3.png">
      </body>`)
    const getCFI = vi.fn(() => 'epubcfi(/6/4!/10)')
    const images = collectSectionImages(d, 7, getCFI)
    expect(images.map(i => i.src)).toEqual(['https://x/1.png', 'https://x/2.svg', 'https://x/3.png'])
    expect(images.map(i => i.alt)).toEqual(['first', 'Plate', ''])
    expect(images.every(i => i.cfi === 'epubcfi(/6/4!/10)')).toBe(true)
    expect(getCFI).toHaveBeenCalledTimes(3)
    expect(getCFI).toHaveBeenLastCalledWith(7, expect.any(Range))
  })

  it('applies the same exclusions as detection', () => {
    const d = doc(`
      <body>
        <img src="https://x/keep.png">
        <img src="https://x/skip.png" zy-enlarge-src="none">
        <img src="https://x/foot.png" zy-footnote>
      </body>`)
    expect(collectSectionImages(d, 0, () => null).map(i => i.src)).toEqual(['https://x/keep.png'])
  })

  it('skips decorative svgs and imgs without src', () => {
    const d = doc('<body><svg><path d="M0"/></svg><img></body>')
    expect(collectSectionImages(d, 0, () => null)).toEqual([])
  })

  it('records a null cfi when the range lookup fails', () => {
    const d = doc('<body><img src="https://x/1.png"></body>')
    const images = collectSectionImages(d, 0, () => { throw new Error('broken section') })
    expect(images[0]?.cfi).toBeNull()
  })
})
