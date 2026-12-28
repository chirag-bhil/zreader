import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookupPayloadForTest, repairJsonAnswerForTest } from './ai.ts'

/* The reported class of failure: a model that answers the lookup with five
 * of the seven fields used to fail the WHOLE lookup with HTTP 502, so the
 * reader saw an error over a 90 %-correct answer. And a model that answered
 * in prose never got a second chance.
 */

afterEach(() => vi.unstubAllGlobals())

describe('the lookup answer', () => {
  it('keeps what the model gave when an optional field is missing', () => {
    const shape = lookupPayloadForTest({
      word: 'ferryman',
      meaning: 'A man who rows a ferry across the river.',
      part_of_speech: 'noun',
      context_explanation: 'He waits at the slip.',
      synonyms: ['boatman'],
      // no example
    })
    expect(shape.ok).toBe(true)
    if (!shape.ok) return
    expect(shape.payload.meaning).toContain('ferry')
    expect(shape.payload.example).toBe('')
    expect(String(shape.payload.notice)).toContain('example')
  })

  it('accepts a model that returns only the meaning', () => {
    const shape = lookupPayloadForTest({ meaning: 'A crossing place.' })
    expect(shape.ok).toBe(true)
    if (!shape.ok) return
    expect(shape.payload.meaning).toBe('A crossing place.')
    expect(String(shape.payload.notice)).toContain('word')
  })

  it('fails honestly when even the meaning is missing', () => {
    expect(lookupPayloadForTest({ word: 'ferryman' }).ok).toBe(false)
    expect(lookupPayloadForTest({}).ok).toBe(false)
  })

  it('never passes a non-string where the popup expects a string', () => {
    const shape = lookupPayloadForTest({
      meaning: 'A man who rows a ferry.',
      part_of_speech: { nope: true },
      synonyms: 'not an array',
      other_meanings: ['ok', 42, 'fine'],
    })
    expect(shape.ok).toBe(true)
    if (!shape.ok) return
    expect(shape.payload.part_of_speech).toBe('')
    expect(shape.payload.synonyms).toEqual([])
    expect(shape.payload.other_meanings).toEqual(['ok', 'fine'])
  })
})

describe('the repair pass', () => {
  it('gives a prose answer exactly one chance to become JSON', async () => {
    const bodies: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"word":"slip","meaning":"A landing stage."}' } }],
      }), { status: 200 })
    }))

    const repaired = await repairJsonAnswerForTest(
      { provider: 'custom', baseUrl: 'https://gateway.test/v1', model: 'm', apiKey: 'k' } as never,
      'You explain words as JSON.',
      'The word means a landing stage.',
      'lookup',
    )
    expect(repaired).toContain('landing stage')
    expect(bodies).toHaveLength(1)
  })

  it('gives up quietly instead of failing the whole lookup', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })))
    const repaired = await repairJsonAnswerForTest(
      { provider: 'custom', baseUrl: 'https://gateway.test/v1', model: 'm', apiKey: 'k' } as never,
      'You explain words as JSON.',
      'prose',
      'lookup',
    )
    expect(repaired).toBeNull()
  })
})
