import { describe, expect, it } from 'vitest'
import { normalizeForMatch, speakerForText } from './theatre'
import type { DialogueSegment } from '../api'

const seg = (quote: string, speaker: string, speakerId: string | null = null): DialogueSegment =>
  ({ quote, speaker, speakerId })

describe('normalizeForMatch', () => {
  it('collapses punctuation, curly quotes and whitespace', () => {
    expect(normalizeForMatch('“Why do you wait?” — asked Govinda.'))
      .toBe('why do you wait asked govinda')
  })
})

describe('speakerForText', () => {
  const segments = [
    seg('"Why do you wait?"', 'Govinda', 'c1'),
    seg('"I am waiting for you, Govinda."', 'Vasudeva', 'c2'),
    seg('"Go. The river has much to teach."', 'Vasudeva', 'c2'),
  ]

  it('matches a sentence that wraps the quote (attribution tag after speech)', () => {
    const hit = speakerForText('"Why do you wait?” asked Govinda.', segments)
    expect(hit?.speaker).toBe('Govinda')
  })

  it('matches a substantial sentence inside a multi-sentence quote', () => {
    const hit = speakerForText('Go. The river has much to teach, and to take.', segments)
    expect(hit?.speaker).toBe('Vasudeva')
  })

  it('rejects a bare name that merely appears inside a long quote', () => {
    // a chapter heading like "Gotama" must not inherit the voice of a quote
    // that happens to contain the word
    expect(speakerForText('Gotama', segments)).toBeNull()
    expect(speakerForText('Go.', segments)).toBeNull()
  })

  it('does not match a word inside another word', () => {
    expect(speakerForText('The YESterday he described was long.', segments)).toBeNull()
  })

  it('returns the longest quote when several match', () => {
    const multi = [...segments, seg('"Go."', 'Narrator', null)]
    const hit = speakerForText('“Go. The river has much to teach,” said Vasudeva.', multi)
    expect(hit?.speaker).toBe('Vasudeva')
    expect(speakerForText('“Go,” he said.', multi)?.speaker).toBe('Narrator')
  })

  it('tolerates differing whitespace and case between DOM and quote', () => {
    const hit = speakerForText('I  AM   waiting\nfor you, Govinda.', segments)
    expect(hit?.speaker).toBe('Vasudeva')
  })

  it('returns null for narration without a quote', () => {
    expect(speakerForText('The sun rose over the river.', segments)).toBeNull()
    expect(speakerForText('', segments)).toBeNull()
  })
})
