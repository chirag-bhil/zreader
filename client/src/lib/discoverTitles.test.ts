import { describe, expect, it } from 'vitest'
import { titleKey } from './discoverTitles'

describe('titleKey', () => {
  it('treats a trilogy box and its first volume as the same work', () => {
    expect(titleKey('The Summer I Turned Pretty Trilogy'))
      .toBe(titleKey('The Summer I Turned Pretty'))
  })

  it('ignores collection, boxed and omnibus edition words', () => {
    const base = titleKey('Shatter Me')
    expect(titleKey('Shatter Me Collection')).toBe(base)
    expect(titleKey('Shatter Me Boxed Set')).toBe(base)
    expect(titleKey('Shatter Me Omnibus')).toBe(base)
  })

  it('cuts subtitle, series and parenthesised edition noise', () => {
    expect(titleKey('Frankenstein; or, The Modern Prometheus')).toBe('frankenstein')
    expect(titleKey('Dune: Deluxe Edition')).toBe('dune')
    expect(titleKey('The Hobbit (Illustrated)')).toBe('hobbit')
    expect(titleKey('The Hobbit or There and Back Again')).toBe('hobbit')
    expect(titleKey('Dune, Dune Messiah, Children of Dune')).toBe('dune')
  })

  it('normalises case, accents and punctuation', () => {
    expect(titleKey('  ÉLÉGIE — pour un été  ')).toBe('elegie pour un ete')
    expect(titleKey('The Picture of Dorian Gray')).toBe('picture of dorian gray')
  })

  it('does not merge genuinely different titles', () => {
    expect(titleKey('The Invisible Man')).not.toBe(titleKey('The Invisible Woman'))
    expect(titleKey('')).toBe('')
  })
})
