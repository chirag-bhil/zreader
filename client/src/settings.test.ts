import { describe, expect, it } from 'vitest'
import { buildReaderCSS, buildReaderMaterialCSS, defaultSettings, flattenBookTypography, READING_PRESETS } from './settings'

describe('reader page material', () => {
  it('uses a same-origin absolute texture URL that is valid from a blob EPUB document', () => {
    const css = buildReaderMaterialCSS({ ...defaultSettings, texture: 'paper' }, false)
    const url = css.match(/url\("([^"]+\/textures\/paper\.svg)"\)/)?.[1]

    expect(url).toBeTruthy()
    expect(new URL(url!, 'blob:http://reader.example/epub-section').origin).toBe(window.location.origin)
  })

  it('keeps material controls in CSS without invoking a layout setting', () => {
    const baseline = buildReaderMaterialCSS({ ...defaultSettings, texture: 'linen' }, false)
    const updated = buildReaderMaterialCSS({
      ...defaultSettings,
      texture: 'linen',
      textureOpacity: 0.9,
      textureScale: 1.5,
      pageDepth: 0.5,
    }, false)

    expect(updated).toContain('768px 768px')
    expect(updated).toContain('--zreader-page-depth: 50.0')
    expect(updated).not.toEqual(baseline)
  })
})

describe('reader font flatten', () => {
  it('puts headings in the family flatten, not only body copy', () => {
    const css = buildReaderCSS(defaultSettings, false)
    expect(css).toContain('h1, h2, h3, h4, h5, h6')
    expect(css).toContain('font-family: inherit !important')
  })

  it('re-asserts the flatten inline per element, which outranks any book stylesheet', () => {
    const doc = document.implementation.createHTMLDocument('section')
    doc.body.innerHTML = `
      <p>plain paragraph</p>
      <div class="chapter"><p class="hostile">.chapter p { font-family !important } is the Calibre norm</p></div>
      <h1>Chapter title</h1>
      <span class="inline-imp">book-important span</span>
    `

    flattenBookTypography(doc)

    // the hostile body-copy element: family AND size pinned inline-important
    const hostile = doc.querySelector('.hostile') as HTMLElement
    expect(hostile.style.getPropertyValue('font-family')).toBe('inherit')
    expect(hostile.style.getPropertyPriority('font-family')).toBe('important')
    expect(hostile.style.getPropertyValue('font-size')).toBe('max(1rem, 8px)')
    expect(hostile.style.getPropertyPriority('font-size')).toBe('important')

    // headings keep their proportional size but follow the reader's family
    const h1 = doc.querySelector('h1') as HTMLElement
    expect(h1.style.getPropertyValue('font-family')).toBe('inherit')
    expect(h1.style.getPropertyValue('font-size')).toBe('1.6em')

    // a book !important on a span is overridden by the style attribute
    const span = doc.querySelector('.inline-imp') as HTMLElement
    expect(span.style.getPropertyValue('font-family')).toBe('inherit')
    expect(span.style.getPropertyPriority('font-family')).toBe('important')

    // a section reload re-applies cleanly (idempotent)
    flattenBookTypography(doc)
    expect(hostile.style.getPropertyValue('font-family')).toBe('inherit')
  })
})

describe('reading presets', () => {
  it('pins dark mode on the preset whose look IS a dark page', () => {
    // "Calm dark page" applied in Auto/Light mode used to resolve to the
    // ink theme's near-white light palette — the exact opposite of the label
    const midnight = READING_PRESETS.find(p => p.id === 'midnight-ink')!
    expect(midnight.mode).toBe('dark')
    // light-looking presets leave the reader's brightness mode alone
    expect(READING_PRESETS.filter(p => p.mode).map(p => p.id)).toEqual(['midnight-ink'])
  })
})
