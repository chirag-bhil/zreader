import { describe, expect, it } from 'vitest'
import { extractSectionText } from './aiSummary'

describe('section text extraction', () => {
  it('extracts readable content without scripts, styles, or SVG labels', () => {
    const doc = document.implementation.createHTMLDocument()
    doc.body.innerHTML = '<style>hidden</style><p>Hello <strong>reader</strong>.</p><script>bad()</script><svg><title>icon</title></svg>'
    expect(extractSectionText(doc)).toBe('Hello reader.')
  })

  it('returns nothing for an empty document', () => {
    const doc = document.implementation.createHTMLDocument()
    expect(extractSectionText(doc)).toBe('')
  })
})
