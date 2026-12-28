import { describe, expect, it } from 'vitest'
import { buildSelectionContext, paragraphForSelection } from './aiContext'

describe('selection AI context', () => {
  it('uses the semantic paragraph and keeps the selection inside it', () => {
    const doc = document.implementation.createHTMLDocument()
    doc.body.innerHTML = '<div class="page"><p>Before <strong>selected text</strong> after.</p></div>'
    const strong = doc.querySelector('strong')!
    const range = doc.createRange()
    range.selectNodeContents(strong)

    expect(paragraphForSelection(range)).toBe('Before selected text after.')
    expect(buildSelectionContext(range, { bookId: 'book-1', sectionIndex: 2, totalSections: 10, sectionFraction: 0.4 })).toMatchObject({
      version: 1,
      bookId: 'book-1',
      source: 'selection',
      selection: 'selected text',
      paragraph: 'Before selected text after.',
      sectionIndex: 2,
      totalSections: 10,
      sectionFraction: 0.4,
    })
  })

  it('does not use a broad page div as the surrounding paragraph', () => {
    const doc = document.implementation.createHTMLDocument()
    doc.body.innerHTML = '<div class="page">Page prefix <span>selected text</span> page suffix</div>'
    const span = doc.querySelector('span')!
    const range = doc.createRange()
    range.selectNodeContents(span)

    expect(paragraphForSelection(range)).toBe('selected text')
  })
})
