import { describe, expect, it } from 'vitest'
import { pickChatModel } from './aiModels'

describe('pickChatModel', () => {
  it('skips embedding and audio models', () => {
    expect(pickChatModel(['text-embedding-3-small', 'whisper-1', 'gpt-4o-mini'])).toBe('gpt-4o-mini')
    expect(pickChatModel(['tts-1', 'dall-e-3', 'llama-3.3-70b-versatile'])).toBe('llama-3.3-70b-versatile')
  })

  it('takes the first chat model when the list is all chat models', () => {
    expect(pickChatModel(['gpt-4o', 'gpt-4o-mini'])).toBe('gpt-4o')
  })

  it('ignores blank entries and returns null when nothing usable exists', () => {
    expect(pickChatModel(['', '  ', 'text-embedding-3-large'])).toBeNull()
    expect(pickChatModel([])).toBeNull()
  })

  it('keeps multimodal chat models (vision is still chat)', () => {
    expect(pickChatModel(['gpt-4o'])).toBe('gpt-4o')
    expect(pickChatModel(['meta-llama/Llama-3.2-11B-Vision-Instruct']))
      .toBe('meta-llama/Llama-3.2-11B-Vision-Instruct')
  })
})
