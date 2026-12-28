import { describe, expect, it } from 'vitest'
import { isFootnoteLink, shouldCheckAsFootnote } from './footnotes'

const doc = (html: string): Document => new DOMParser().parseFromString(html, 'text/html')
const anchor = (html: string): HTMLAnchorElement => doc(html).querySelector('a')!

describe('shouldCheckAsFootnote', () => {
  it('flags a lone numeric marker link', () => {
    expect(shouldCheckAsFootnote(anchor('<p>text<a href="#n1">1</a></p>'))).toBe(true)
  })

  it('flags multi-digit markers and bracketed markers', () => {
    expect(shouldCheckAsFootnote(anchor('<p>text<a href="#n1">12</a></p>'))).toBe(true)
    expect(shouldCheckAsFootnote(anchor('<p>text<a href="#n1">[1</a></p>'))).toBe(true)
  })

  it('rejects links when two or more numeric siblings form a navigation list', () => {
    const a = anchor('<nav><a href="#c1">1</a><a href="#c2">2</a><a href="#c3">3</a></nav>')
    expect(shouldCheckAsFootnote(a)).toBe(false)
  })

  it('rejects non-numeric marker text', () => {
    expect(shouldCheckAsFootnote(anchor('<p>text<a href="#next">next</a></p>'))).toBe(false)
  })
})

describe('isFootnoteLink', () => {
  it('accepts known footnote classes directly', () => {
    expect(isFootnoteLink(anchor('<p><a href="#n1" class="footnote-link">1</a></p>'))).toBe(true)
    expect(isFootnoteLink(anchor('<p><a href="#n1" class="duokan-footnote">1</a></p>'))).toBe(true)
  })

  it('rejects nav-lists even when the marker looks numeric', () => {
    const a = anchor('<ol><li><a href="#a">1</a></li><li><a href="#b">2</a></li><li><a href="#c">3</a></li></ol>')
    expect(isFootnoteLink(a)).toBe(false)
  })

  it('accepts the standard EPUB noteref markup with a non-numeric marker', () => {
    // Calibre-style export (Atomic Habits): epub:type="noteref" + role="doc-noteref",
    // marker text is an asterisk — neither the class nor numeric heuristics match
    expect(isFootnoteLink(anchor('<p><a epub:type="noteref" role="doc-noteref" href="42_Footnote.xhtml#fn1">*</a></p>'))).toBe(true)
    expect(isFootnoteLink(anchor('<p><a epub:type="noteref" href="#fn1">*</a></p>'))).toBe(true)
    expect(isFootnoteLink(anchor('<p><a role="doc-noteref" href="#fn1">*</a></p>'))).toBe(true)
  })

  it('accepts a noteref declared alongside other epub:type tokens', () => {
    expect(isFootnoteLink(anchor('<p><a epub:type="se: glossary noteref" href="#fn1">*</a></p>'))).toBe(true)
  })

  it('rejects links that are not noterefs', () => {
    expect(isFootnoteLink(anchor('<p><a epub:type="pagebreak" href="#p1">*</a></p>'))).toBe(false)
    expect(isFootnoteLink(anchor('<p><a href="#next">next</a></p>'))).toBe(false)
  })
})
