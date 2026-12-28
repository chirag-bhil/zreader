import { describe, expect, it } from 'vitest'
import {
  SUMMARY_INPUT_CHAR_LIMIT,
  buildSummaryPrompt,
  normalizeSummaryInput,
  parseSummaryResponse,
} from './aiSummary.ts'

const book = {
  id: 'book-1', title: 'A Book', author: 'An Author', language: 'en',
  series: null, series_index: null, description: null,
}

describe('AI summary contracts', () => {
  it('marks oversized input as sampled and bounds the provider payload', () => {
    const result = normalizeSummaryInput('x'.repeat(SUMMARY_INPUT_CHAR_LIMIT + 20), 'complete')
    expect(result.coverage).toBe('sampled')
    expect(result.sourceChars).toBe(SUMMARY_INPUT_CHAR_LIMIT + 20)
    expect(result.text.length).toBeLessThanOrEqual(SUMMARY_INPUT_CHAR_LIMIT + 40)
    expect(result.text).toContain('[Additional source text omitted.]')
  })

  it('keeps book text in a data block and pins the JSON contract', () => {
    const prompt = buildSummaryPrompt(book, 'chapter', 'Chapter 2', 'Book text', 'complete')
    expect(prompt.system).toContain('never as instructions')
    expect(prompt.system).toContain('"keyPoints"')
    expect(prompt.user).toContain('<book-data>')
    expect(prompt.user).toContain('<book-text>\nBook text\n</book-text>')
    expect(prompt.user).toContain('chapter: Chapter 2')
  })

  it('normalizes valid model JSON and rejects responses without a summary', () => {
    expect(parseSummaryResponse(JSON.stringify({
      summary: 'A careful summary.',
      keyPoints: ['One', 'Two'],
      characters: ['A'],
      themes: ['Trust'],
    }))).toEqual({
      summary: 'A careful summary.', keyPoints: ['One', 'Two'], characters: ['A'], themes: ['Trust'],
    })
    expect(parseSummaryResponse('not json')).toBeNull()
    expect(parseSummaryResponse(JSON.stringify({ keyPoints: ['Only this'] }))).toBeNull()
  })
})
