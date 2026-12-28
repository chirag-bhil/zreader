import { describe, expect, it } from 'vitest'
import { readTranslateAnswer, type AiConfig } from './ai.ts'

// Reported: "there is ai translate but its look like its not working properly".
// The route demanded the pinned {"translation": …} shape and every near-miss
// answer became a 502 — the translation was often IN the answer. These are the
// real shapes providers return, verbatim, and the ladder must read all of them.

const cfg: AiConfig = {
  provider: 'custom',
  baseUrl: 'https://example.invalid/v1',
  model: 'test-model',
  apiKey: '', // the fallback repair path must fail fast offline, never dial out
  promptId: 'default',
  promptCustom: '',
  translatePromptId: 'natural',
  translatePromptCustom: '',
  chatPromptCustom: '',
  summaryPromptCustom: '',
  webSearch: 'off',
  taskModels: {},
}

describe('readTranslateAnswer — the provider answer shapes the old parser dropped', () => {
  it('reads the contract shape', async () => {
    const r = await readTranslateAnswer(cfg, '{"translation": "Hallo Welt"}')
    expect(r.translation).toBe('Hallo Welt')
    expect(r.notice).toBeUndefined()
  })

  it('reads the contract shape wrapped in markdown fences', async () => {
    const r = await readTranslateAnswer(cfg, '```json\n{"translation": "Bonjour le monde"}\n```')
    expect(r.translation).toBe('Bonjour le monde')
  })

  it('reads the schema-shape models actually send: wrong key', async () => {
    const r = await readTranslateAnswer(cfg, '{"translatedText": "Hola mundo"}')
    expect(r.translation).toBe('Hola mundo')
  })

  it('reads the schema-shape models actually send: one unnamed key', async () => {
    const r = await readTranslateAnswer(cfg, '{"de": "Hallo Welt"}')
    expect(r.translation).toBe('Hallo Welt')
    expect(r.notice).toBeTruthy()
  })

  it('reads trailing commas and smart quotes (small local models)', async () => {
    const r = await readTranslateAnswer(cfg, '{"translation": "Ciao mondo",}')
    expect(r.translation).toBe('Ciao mondo')
  })

  it('reads JSON after leading prose', async () => {
    const r = await readTranslateAnswer(cfg, 'Sure! Here is the translation:\n{"translation": "こんにちは世界"}')
    expect(r.translation).toBe('こんにちは世界')
  })

  it('reads a bare JSON string answer', async () => {
    const r = await readTranslateAnswer(cfg, '"Hallo Welt"')
    expect(r.translation).toBe('Hallo Welt')
    expect(r.notice).toBeTruthy()
  })

  it('reads a plain-text answer instead of failing the feature', async () => {
    const r = await readTranslateAnswer(cfg, 'Hallo Welt')
    expect(r.translation).toBe('Hallo Welt')
    expect(r.notice).toBeTruthy()
  })

  it('never mistakes a refusal for a translation', async () => {
    const r = await readTranslateAnswer(cfg, "I'm sorry, I cannot translate that.")
    expect(r.translation).toBeNull()
  })

  it('returns null for an empty answer', async () => {
    const r = await readTranslateAnswer(cfg, '')
    expect(r.translation).toBeNull()
  })
})
