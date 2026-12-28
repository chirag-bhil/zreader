import { describe, expect, it } from 'vitest'
import {
  buildExtractionPrompt, diagnoseExtractionError, mergeExtraction, normalizeName, parseExtractionResponse,
  type CharacterEntry,
} from './aiCharacters.ts'
import { HttpError, QuotaError } from './ai.ts'

const entry = (over: Partial<CharacterEntry> & { name: string }): CharacterEntry => ({
  id: `id-${over.name}`,
  norm: normalizeName(over.name),
  aliases: [],
  description: '',
  first_section: 0,
  last_section: 0,
  mention_count: 1,
  isUserOverridden: false,
  ...over,
})

describe('normalizeName', () => {
  it('collapses case, quotes and punctuation', () => {
    expect(normalizeName('  Siddhartha ')).toBe('siddhartha')
    expect(normalizeName("Vasudeva's")).toBe('vasudevas')
    expect(normalizeName('Govinda, the friend')).toBe('govinda the friend')
  })
})

describe('mergeExtraction', () => {
  it('matches epithets to known characters and grows their aliases', () => {
    const known = [entry({ name: 'Vasudeva', description: 'The ferryman of the river.' })]
    const result = mergeExtraction(known, [{
      name: 'The ferryman',
      aliases: ['Vasudeva'],
      description: 'The old ferryman who guides Siddhartha.',
      mentioned: true,
    }], 4)
    expect(result.created).toBe(0)
    const vasudeva: CharacterEntry = result.known[0]!
    expect(vasudeva.aliases.some(a => normalizeName(a) === 'the ferryman')).toBe(true)
    expect(vasudeva.last_section).toBe(4)
    expect(vasudeva.mention_count).toBe(2)
  })

  it('creates new characters and keeps descriptions moving forward', () => {
    const known = [entry({ name: 'Siddhartha' })]
    const result = mergeExtraction(known, [
      { name: 'Kamala', aliases: [], description: 'A courtesan who teaches him the city.', mentioned: true },
      { name: 'Siddhartha', aliases: [], description: 'A seeker gone to the city.', mentioned: true },
    ], 5)
    expect(result.created).toBe(1)
    const siddhartha = result.known.find((c: CharacterEntry) => c.name === 'Siddhartha')!
    expect(siddhartha.description).toBe('A seeker gone to the city.')
    expect(result.known.some((c: CharacterEntry) => c.name === 'Kamala')).toBe(true)
  })

  it('reports only characters actually mentioned in the current section', () => {
    const known = [
      entry({ id: 'id-siddhartha', name: 'Siddhartha', last_section: 0, mention_count: 1 }),
      entry({ id: 'id-govinda', name: 'Govinda', last_section: 0, mention_count: 1 }),
    ]
    const result = mergeExtraction(known, [
      { name: 'Siddhartha', aliases: [], description: 'Known but absent.', mentioned: false },
      { name: 'Govinda', aliases: [], description: 'Present in this chapter.', mentioned: true },
    ], 1)
    expect(result.mentionedIds).toEqual(['id-govinda'])
    expect(result.known.find(c => c.id === 'id-siddhartha')?.last_section).toBe(0)
    expect(result.known.find(c => c.id === 'id-govinda')?.last_section).toBe(1)
  })

  it('never overwrites a user-edited description', () => {
    const known = [entry({ name: 'Govinda', description: 'AI text', isUserOverridden: true })]
    const result = mergeExtraction(known, [
      { name: 'Govinda', aliases: [], description: 'Different AI text', mentioned: true },
    ], 2)
    expect(result.known[0]!.description).toBe('AI text')
  })

  it('ignores junk names', () => {
    const result = mergeExtraction([], [
      { name: '   ', aliases: [], description: '', mentioned: true },
      { name: 'a b c d e f g h i j', aliases: [], description: 'too many words', mentioned: true },
    ], 0)
    expect(result.created).toBe(0)
  })

  it('caps the stored alias list at 12', () => {
    const known = [entry({ name: 'Vasudeva', description: 'The ferryman.' })]
    const aliases = Array.from({ length: 30 }, (_, i) => `epithet ${String.fromCharCode(97 + (i % 26))}${i}`)
    const result = mergeExtraction(known, [{
      name: 'Vasudeva',
      aliases,
      description: 'The ferryman.',
      mentioned: true,
    }], 4)
    expect(result.known[0]!.aliases.length).toBeLessThanOrEqual(12)
  })
})

describe('parseExtractionResponse', () => {
  it('parses strict JSON and tolerates wrapped prose', () => {
    const strict = '{"characters":[{"name":"Kamala","aliases":[],"description":"x","mentioned":true}]}'
    expect(parseExtractionResponse(strict)).toMatchObject({
      valid: true,
      characters: [{ name: 'Kamala', mentioned: true }],
    })
    const wrapped = 'Here you go:\n{"characters":[{"name":"Kamala","aliases":[],"description":"x","mentioned":false}]}\nDone.'
    expect(parseExtractionResponse(wrapped)).toMatchObject({
      valid: true,
      characters: [{ name: 'Kamala', mentioned: false }],
    })
  })

  it('distinguishes a valid empty chapter from malformed output', () => {
    expect(parseExtractionResponse('{"characters":[]}')).toEqual({
      valid: true, characters: [], unreadable: 0, salvaged: false,
    })
    expect(parseExtractionResponse('no json here')).toMatchObject({ valid: false })
    expect(parseExtractionResponse('{"characters":[{"description":"missing name"}]}')).toMatchObject({ valid: false })
  })

  it('salvages a comma-separated aliases string (common small-model dialect)', () => {
    const r = parseExtractionResponse('{"characters":[{"name":"Mira","aliases":"Kali, Mother Kali"}]}')
    expect(r).toMatchObject({
      valid: true,
      characters: [{ name: 'Mira', aliases: ['Kali', 'Mother Kali'] }],
    })
  })

  it('reads every shape providers actually send', () => {
    // fenced output
    expect(parseExtractionResponse('```json\n{"characters":[{"name":"Govinda","mentioned":true}]}\n```'))
      .toMatchObject({ valid: true, characters: [{ name: 'Govinda' }] })
    // near-miss envelope key
    expect(parseExtractionResponse('{"cast":[{"name":"Kamala"}]}'))
      .toMatchObject({ valid: true, characters: [{ name: 'Kamala' }], salvaged: true })
    // bare JSON array
    expect(parseExtractionResponse('[{"name":"Vasudeva","aliases":["the ferryman"]}]'))
      .toMatchObject({ valid: true, characters: [{ name: 'Vasudeva', aliases: ['the ferryman'] }] })
    // truncation mid-array (output cap cut it off): completed entries survive
    const truncated = '{"characters":[{"name":"Siddhartha","description":"the seeker"},{"name":"Govinda","descrip'
    expect(parseExtractionResponse(truncated)).toMatchObject({
      valid: true,
      characters: [{ name: 'Siddhartha' }],
      salvaged: true,
    })
    // one bad entry no longer hides its neighbours
    const mixed = '{"characters":[{"description":"no name"},{"name":"Kamala"},{"name":"Mira","mentioned":"false"}]}'
    expect(parseExtractionResponse(mixed)).toMatchObject({
      valid: true,
      characters: [{ name: 'Kamala' }, { name: 'Mira', mentioned: false }],
      unreadable: 1,
    })
    // unquoted keys / trailing commas (local models)
    expect(parseExtractionResponse('{characters:[{name:"Govinda",mentioned:true,}]}'))
      .toMatchObject({ valid: true, characters: [{ name: 'Govinda', mentioned: true }] })
  })
})

describe('character extraction diagnostics', () => {
  const cfg = { provider: 'nvidia', model: 'free-model' }

  it('identifies a free-tier rate limit and retry window', () => {
    const error = new HttpError(
      429,
      JSON.stringify({ error: { message: 'Rate limit exceeded for requests per minute' } }),
      new Headers({ 'retry-after': '12' }),
    )
    expect(diagnoseExtractionError(error, 3, cfg)).toMatchObject({
      code: 'rate-limit',
      httpStatus: 429,
      retryAfterSeconds: 13,
      provider: 'nvidia',
      model: 'free-model',
      section: 3,
      detail: 'Rate limit exceeded for requests per minute',
    })
  })

  it('separates quota, context and model availability failures', () => {
    expect(diagnoseExtractionError(new QuotaError('quota exhausted'), 1, cfg).code).toBe('quota')
    expect(diagnoseExtractionError(
      new HttpError(400, '{"error":{"message":"This model maximum context length is 8192 tokens"}}'),
      1,
      cfg,
    )).toMatchObject({ code: 'context-limit', httpStatus: 400 })
    expect(diagnoseExtractionError(
      new HttpError(404, '{"error":{"message":"The model does not exist or is unavailable"}}'),
      1,
      cfg,
    )).toMatchObject({ code: 'model-unavailable', httpStatus: 404 })
  })
})

describe('buildExtractionPrompt', () => {
  it('wraps book content as untrusted data and primes the known cast', () => {
    const prompt = buildExtractionPrompt('Chapter 3', 'Chapter text here…', [
      { name: 'Siddhartha', aliases: ['the Brahmin\'s son'], description: 'A seeker.' },
    ])
    expect(prompt.system).toContain('SPOILER-SAFE')
    expect(prompt.system).toContain('untrusted book content')
    expect(prompt.user).toContain('<cast-so-far>')
    expect(prompt.user).toContain("the Brahmin's son")
    expect(prompt.user).toContain('<chapter-text>')
  })
})
