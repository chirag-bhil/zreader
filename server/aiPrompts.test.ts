import { describe, expect, it } from 'vitest'
import { validatePromptSelection, validatePromptTemplate } from './aiPrompts.ts'

describe('validatePromptTemplate', () => {
  it('requires the context placeholders for lookup prompts', () => {
    expect(validatePromptTemplate('lookup', 'Explain {text} in {langname}.')).toMatchObject({
      ok: false,
      message: 'prompt must include {paragraph}',
    })
    expect(validatePromptTemplate('lookup', 'Explain {text} with {paragraph} in {langname}.')).toEqual({
      ok: true,
      template: 'Explain {text} with {paragraph} in {langname}.',
    })
  })

  it('rejects unknown placeholders and accepts translation contracts', () => {
    expect(validatePromptTemplate('translate', 'Translate {text} to {target}.')).toMatchObject({
      ok: false,
      message: 'unsupported placeholder: {target}',
    })
    expect(validatePromptTemplate('translate', 'Translate {text} into {langname}.').ok).toBe(true)
  })
})

describe('validatePromptSelection', () => {
  const saved = (id: string) => id === 'good'
    ? { kind: 'lookup', template: '{text} {paragraph} {langname}' }
    : undefined

  it('validates saved prompt existence and kind', () => {
    expect(validatePromptSelection('lookup', 'prompt:missing', '', saved)).toMatchObject({ ok: false })
    expect(validatePromptSelection('lookup', 'prompt:good', '', saved)).toEqual({ ok: true })
    expect(validatePromptSelection('translate', 'prompt:good', '', saved)).toMatchObject({ ok: false })
    expect(validatePromptSelection('lookup', 'made-up', '', saved)).toMatchObject({
      ok: false,
      message: 'unknown lookup prompt: made-up',
    })
  })
})
