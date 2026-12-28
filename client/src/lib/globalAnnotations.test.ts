import { describe, expect, it } from 'vitest'
import { findGlobalMatches, findTextRanges, sourceCfiFromSyntheticValue } from './globalAnnotations'

const doc = (html: string): Document => new DOMParser().parseFromString(html, 'text/html')

describe('findTextRanges', () => {
  it('finds every exact occurrence across text nodes', () => {
    const d = doc('<p>Alice fell down. Alice got up. Alice!</p>')
    const ranges = findTextRanges(d, 'Alice')
    expect(ranges.length).toBe(3)
    for (const r of ranges) expect(r.toString()).toBe('Alice')
  })

  it('matches text spanning multiple text nodes', () => {
    const d = doc('<p>Hello <em>brave</em> world</p>')
    const ranges = findTextRanges(d, 'brave')
    expect(ranges.length).toBe(1)
    expect(ranges[0]!.toString()).toBe('brave')
  })

  it('skips script and style content', () => {
    const d = doc('<p>Alice</p><script>var Alice = 1;</script><style>.Alice{}</style>')
    const ranges = findTextRanges(d, 'Alice')
    expect(ranges.length).toBe(1)
  })

  it('returns nothing for a non-existent phrase', () => {
    const d = doc('<p>Once upon a time</p>')
    expect(findTextRanges(d, 'never appeared')).toEqual([])
  })

  it('falls back to the ruby-stripped text when the stored text contains <rt> markup', () => {
    // stored text captured with literal ruby markup — the walker skips the
    // <rt> node, so the stripped needle 漢字 matches the ruby base instead
    const d = doc('<p>\u524D\u6587<ruby>\u6F22\u5B57<rt>\u304B\u3093\u3058</rt></ruby></p>')
    const ranges = findTextRanges(d, '\u6F22\u5B57<rt>\u304B\u3093\u3058</rt>')
    expect(ranges.length).toBe(1)
    expect(ranges[0]!.toString()).toBe('\u6F22\u5B57')
  })

  it('collapses inline furigana in the needle as a last resort', () => {
    const d = doc('<p>\u6F22\u5B57\u3068\u304B\u3093\u3058</p>')
    // selection cut mid-reading: 漢かん字 → collapsed 漢字 (kana between kanji
    // dropped) matches the document text
    const ranges = findTextRanges(d, '\u6F22\u304B\u3093\u5B57')
    expect(ranges.length).toBe(1)
    expect(ranges[0]!.toString()).toBe('\u6F22\u5B57')
  })
})

describe('findGlobalMatches', () => {
  it('keys matches with the synthetic #g marker so they can never collide with real CFIs', () => {
    const d = doc('<p>cat cat cat</p>')
    const matches = findGlobalMatches(d, 'epubcfi(/6/2!/4)', 3, 'cat', 2)
    expect(matches).toHaveLength(2)
    expect(matches[0]!.key).toBe('epubcfi(/6/2!/4)#g3-0')
    expect(matches[1]!.key).toBe('epubcfi(/6/2!/4)#g3-1')
  })

  it('caps the fan-out at the given limit', () => {
    const d = doc(`<p>${'a '.repeat(500)}</p>`)
    expect(findGlobalMatches(d, 'epubcfi(/6/2!/4)', 0, 'a', 10)).toHaveLength(10)
  })
})

describe('sourceCfiFromSyntheticValue', () => {
  it('recovers the original cfi and passes plain values through', () => {
    expect(sourceCfiFromSyntheticValue('epubcfi(/6/2!/4)#g3-1')).toBe('epubcfi(/6/2!/4)')
    expect(sourceCfiFromSyntheticValue('epubcfi(/6/2!/4)')).toBe('epubcfi(/6/2!/4)')
  })
})
