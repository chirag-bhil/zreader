import { describe, expect, it } from 'vitest'
import { normalizeAiChatContext } from './aiContext.ts'

describe('normalizeAiChatContext', () => {
  it('adds the version and stable chat-book identity to legacy context', () => {
    const result = normalizeAiChatContext({ selection: 'word', paragraph: 'A word in context.' }, 'book-1')
    expect(result).toEqual({
      ok: true,
      context: {
        version: 1,
        bookId: 'book-1',
        source: 'selection',
        selection: 'word',
        paragraph: 'A word in context.',
      },
    })
  })

  it('rejects another book and impossible positions', () => {
    expect(normalizeAiChatContext({ version: 1, bookId: 'book-2' }, 'book-1')).toMatchObject({
      ok: false,
      message: 'context book does not match the chat book',
    })
    expect(normalizeAiChatContext({ version: 1, totalSections: 3, sectionIndex: 3 }, 'book-1')).toMatchObject({
      ok: false,
      message: 'sectionIndex is outside totalSections',
    })
  })

  it('drops a paragraph that does not contain the selected text', () => {
    const result = normalizeAiChatContext({
      version: 1,
      bookId: 'book-1',
      source: 'selection',
      selection: 'selected text',
      paragraph: 'unrelated page text',
    }, 'book-1')
    expect(result).toMatchObject({ ok: true, context: { selection: 'selected text' } })
    expect(result.ok && result.context.paragraph).toBeUndefined()
  })

  it('accepts the live fraction within the current section while keeping old contexts valid', () => {
    const result = normalizeAiChatContext({
      version: 1,
      bookId: 'book-1',
      source: 'reader',
      sectionIndex: 2,
      totalSections: 5,
      progressFraction: 0.48,
      sectionFraction: 0.73,
    }, 'book-1')
    expect(result).toMatchObject({ ok: true, context: { sectionFraction: 0.73 } })
  })
})
