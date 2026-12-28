import { describe, expect, it } from 'vitest'
import { extractCastCandidates, resolveName, type CastCandidate } from './aiCastResolve.ts'
import { normalizeName } from './aiContext.ts'

const cast: CastCandidate[] = [
  { id: 'kalle', name: 'Kalle Blomkvist', norm: 'kalle blomkvist', aliases: [] },
  { id: 'petter', name: 'Petter Blomkvist', norm: 'petter blomkvist', aliases: [] },
  { id: 'rudolf', name: 'Rudolf Blomkvist', norm: 'rudolf blomkvist', aliases: [] },
]

describe('resolveName', () => {
  it('resolves an exact full name to that cast entry', () => {
    const result = resolveName(cast, 'Kalle Blomkvist')
    expect(result.kind).toBe('match')
    if (result.kind !== 'match') return
    expect(result.via).toBe('exact')
    expect(result.candidate.id).toBe('kalle')
  })

  it('reports a shared surname as ambiguous instead of picking one', () => {
    const result = resolveName(cast, 'Blomkvist')
    expect(result.kind).toBe('ambiguous')
    if (result.kind !== 'ambiguous') return
    const ids = result.candidates.map(candidate => candidate.id)
    expect(ids).toContain('petter')
    expect(ids).toContain('rudolf')
  })

  it('resolves a bare first name by token when only one candidate owns it', () => {
    const result = resolveName(cast, 'Kalle')
    expect(result.kind).toBe('match')
    if (result.kind !== 'match') return
    expect(result.via).toBe('token')
    expect(result.candidate.id).toBe('kalle')
  })

  it('normalises possessives, hyphens and extra spaces the way the shared normalizer does', () => {
    // normalizeName is shared and does not split hyphens or strip a trailing
    // "'s" — assert the real behaviour rather than change it here.
    expect(normalizeName("Blomkvist's")).toBe('blomkvists')
    expect(normalizeName('Kalle-Blomkvist')).toBe('kalle-blomkvist')
    expect(normalizeName('Kalle  Blomkvist')).toBe('kalle blomkvist')

    const spaced = resolveName(cast, 'Kalle  Blomkvist')
    expect(spaced.kind).toBe('match')
    if (spaced.kind === 'match') expect(spaced.candidate.id).toBe('kalle')

    // no exact/alias/token hit for the hyphenated or possessive spelling
    expect(resolveName(cast, 'Kalle-Blomkvist').kind).toBe('miss')
    expect(resolveName(cast, "Blomkvist's").kind).toBe('miss')
  })

  it('misses a short common word and a name nobody in the cast has', () => {
    expect(resolveName(cast, 'the').kind).toBe('miss')
    expect(resolveName(cast, 'river').kind).toBe('miss')
  })

  it('never returns a match when two candidates tie on the query', () => {
    const tied: CastCandidate[] = [
      { id: 'anna-k', name: 'Anna Karenina', norm: 'anna karenina', aliases: [] },
      { id: 'anna-v', name: 'Anna Vronsky', norm: 'anna vronsky', aliases: [] },
    ]
    const result = resolveName(tied, 'Anna')
    expect(result.kind).toBe('ambiguous')
    if (result.kind === 'ambiguous') expect(result.candidates).toHaveLength(2)
  })
})

describe('extractCastCandidates', () => {
  it('merges a first name into its full name and keeps the surname as an alias', () => {
    const prose = 'Anna Karenina stepped off the train. Anna said nothing to Mr Oblonsky. '
      + 'Oblonsky laughed at the porter. Anna turned away. Levin watched the river. '
      + 'the station clock struck.'
    const candidates = extractCastCandidates(prose)

    const anna = candidates.find(candidate =>
      candidate.norm === 'anna' || candidate.norm === 'anna karenina')
    expect(anna).toBeDefined()
    expect(anna?.aliases.some(alias => normalizeName(alias) === 'karenina')).toBe(true)
    // "Anna Karenina" and "Anna" are one person, not two entries
    expect(candidates.filter(candidate =>
      candidate.norm === 'anna' || candidate.norm === 'anna karenina')).toHaveLength(1)

    // the stopword list is the false-positive filter: no "Mr", no "The"
    expect(candidates.some(candidate => candidate.norm === 'mr' || candidate.norm === 'the')).toBe(false)
    // lowercase ordinary words are never candidates
    expect(candidates.some(candidate =>
      ['river', 'porter', 'station'].includes(candidate.norm))).toBe(false)
  })

  it('ignores bracket headers instead of reading them as names', () => {
    const candidates = extractCastCandidates('[Chapter 3] Anna Karenina')
    expect(candidates.map(candidate => candidate.norm)).toEqual(['anna karenina'])
  })

  it('drops sentence-initial function words and contractions', () => {
    const prose = 'After the rain, Anna Karenina went out. Altogether she was calm. '
      + 'I’m sure of it. Moreover Levin agreed. Another night passed. Suddenly Vronsky appeared.'
    const candidates = extractCastCandidates(prose)
    const norms = candidates.map(candidate => candidate.norm)
    for (const junk of ['after', 'altogether', 'another', 'moreover', 'suddenly', 'rain', 'night']) {
      expect(norms).not.toContain(junk)
    }
    expect(candidates.some(candidate => /['’]/.test(candidate.name))).toBe(false)
    expect(norms).toContain('anna karenina')
    expect(norms.some(norm => norm.includes('vronsky'))).toBe(true)
    expect(norms.some(norm => norm.includes('levin'))).toBe(true)
  })

  it('returns nothing for empty text', () => {
    expect(extractCastCandidates('')).toEqual([])
  })
})
