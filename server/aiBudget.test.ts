import { describe, expect, it } from 'vitest'
import { estimateTokens, inputBudget, trimConversation, truncateToTokens, type TrimmedMessage } from './aiBudget.ts'

/* The reported failure: a chat that read three chapters and then went
 * silent — the conversation (up to 24 000 characters per chapter, re-sent
 * on every turn) outgrew the model's window and the request came back 400
 * after the reader had already paid for the reads.
 */

const SMALL = { context: 8_192, maxOutput: 2_048 }
const MEDIUM = { context: 32_000, maxOutput: 4_096 }

describe('the token estimate', () => {
  it('counts latin script at about four characters a token', () => {
    expect(estimateTokens('a'.repeat(400))).toBe(100)
  })

  it('counts CJK at about one character a token', () => {
    // a Chinese sentence is ~4× the tokens of the same length in english —
    // guessing otherwise overruns the window and 400s
    expect(estimateTokens('字'.repeat(100))).toBe(100)
    expect(estimateTokens('字'.repeat(100))).toBeGreaterThan(estimateTokens('a'.repeat(100)))
  })

  it('is zero for nothing', () => {
    expect(estimateTokens('')).toBe(0)
  })
})

describe('the input budget', () => {
  it('leaves room for the answer and the prompt', () => {
    const budget = inputBudget(SMALL)
    expect(budget.maxOutputTokens).toBe(2048)
    expect(budget.maxInputTokens).toBeLessThan(SMALL.context - 2048)
    expect(budget.maxInputTokens).toBeGreaterThan(512)
  })

  it('never asks for more output than the model has', () => {
    expect(inputBudget({ context: 32_000, maxOutput: 999 }).maxOutputTokens).toBe(999)
    expect(inputBudget({ context: 32_000, maxOutput: 99_999 }).maxOutputTokens).toBe(4096)
  })
})

describe('truncating to a token budget', () => {
  it('keeps a text that fits', () => {
    expect(truncateToTokens('hello world', 100)).toBe('hello world')
  })

  it('cuts a text that does not', () => {
    const cut = truncateToTokens('word '.repeat(500), 50)
    expect(estimateTokens(cut)).toBeLessThanOrEqual(50)
  })
})

describe('trimming a tool conversation', () => {
  const toolConversation = (results: number): TrimmedMessage[] => {
    const messages: TrimmedMessage[] = [
      { role: 'system', content: 'You are a reading partner.' },
      { role: 'user', content: 'Read chapters 1 to 3 and tell me what happens.' },
    ]
    for (let i = 0; i < results; i++) {
      messages.push({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: `call_${i}`, name: 'read_chapter', args: { chapter: `${i}` } }],
      })
      messages.push({
        role: 'tool',
        toolCallId: `call_${i}`,
        name: 'read_chapter',
        content: `Chapter ${i} `.repeat(4_000),
      })
    }
    messages.push({ role: 'user', content: 'And what does that mean?' })
    return messages
  }

  it('brings a six-chapter conversation inside a small model', () => {
    const trimmed = trimConversation(toolConversation(6), SMALL)
    const size = estimateTokens(trimmed.messages.map(m => m.content).join('\n'))
    expect(size).toBeLessThanOrEqual(SMALL.context)
  })

  it('brings a six-chapter conversation inside a medium model too', () => {
    const trimmed = trimConversation(toolConversation(6), MEDIUM)
    const size = estimateTokens(trimmed.messages.map(m => m.content).join('\n'))
    expect(size).toBeLessThanOrEqual(MEDIUM.context)
  })

  it('never leaves a tool result without its assistant parent', () => {
    const trimmed = trimConversation(toolConversation(6), SMALL)
    const ids = new Set(
      trimmed.messages
        .filter(m => m.role === 'assistant')
        .flatMap(m => (m.toolCalls ?? []).map(call => call.id)),
    )
    for (const message of trimmed.messages) {
      if (message.role !== 'tool') continue
      expect(ids.has(message.toolCallId ?? '')).toBe(true)
    }
  })

  it('keeps the question and the freshest tool result', () => {
    const trimmed = trimConversation(toolConversation(6), SMALL)
    expect(trimmed.messages.at(-1)?.content).toBe('And what does that mean?')
    const tools = trimmed.messages.filter(m => m.role === 'tool')
    expect(tools.at(-1)?.content).toContain('Chapter 5 ')
  })

  it('says what it cut', () => {
    const trimmed = trimConversation(toolConversation(6), SMALL)
    expect(trimmed.notice).toBeTruthy()
  })

  it('leaves a conversation that fits alone', () => {
    const messages: TrimmedMessage[] = [
      { role: 'system', content: 'system' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ]
    const trimmed = trimConversation(messages, MEDIUM)
    expect(trimmed.messages).toHaveLength(3)
    expect(trimmed.notice).toBeNull()
  })

  it('drops old question-and-answer pairs before it clips evidence', () => {
    const messages: TrimmedMessage[] = [
      { role: 'system', content: 'system' },
      { role: 'user', content: 'old question '.repeat(400) },
      { role: 'assistant', content: 'old answer '.repeat(400) },
      { role: 'user', content: 'new question' },
      { role: 'assistant', content: 'new answer' },
    ]
    const trimmed = trimConversation(messages, { context: 1_024, maxOutput: 256 })
    expect(trimmed.messages.some(m => m.content.startsWith('old question'))).toBe(false)
    expect(trimmed.messages.some(m => m.content === 'new question')).toBe(true)
  })
})
