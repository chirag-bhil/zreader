import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildOpenAiBody,
  clearRejectedParams,
  detectRejectedParam,
  looksLikeParamComplaint,
  noteRejectedParam,
  reasoningShape,
  wireSupport,
} from './aiParams.ts'
import { callProvider, type AiConfig } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'

/* The reported failure: a provider answered every character-extraction
 * request with HTTP 400 invalid_request_error, because the request carried a
 * `reasoning` block the model did not accept. The fix has two halves — never
 * send a parameter the model did not ask for, and believe a provider that
 * refuses one.
 */

const config = (overrides: Partial<AiConfig> = {}): AiConfig => ({
  provider: 'custom',
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'openai/gpt-4o-mini',
  apiKey: 'secret',
  promptId: 'context',
  promptCustom: '',
  translatePromptId: 'natural',
  translatePromptCustom: '',
  chatPromptCustom: '',
  summaryPromptCustom: '',
  webSearch: 'off',
  taskModels: {},
  ...overrides,
})

afterEach(() => {
  vi.unstubAllGlobals()
  clearRejectedParams()
})

describe('what a model accepts on the wire', () => {
  it('sends no thinking budget to a model that does not think out loud', () => {
    const support = wireSupport({ provider: 'custom', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' })
    expect(support.reasoning).toBe(false)
    const { body, sent } = buildOpenAiBody({
      target: { provider: 'custom', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 1024,
      reasoningBudget: 512,
    })
    expect(body.reasoning).toBeUndefined()
    expect(sent).not.toContain('reasoning')
  })

  it('bounds the thinking of a model that thinks out loud', () => {
    const target = { provider: 'custom', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-r1' }
    expect(reasoningShape(target)).toBe('max_tokens')
    const { body } = buildOpenAiBody({
      target,
      model: target.model,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 1024,
      reasoningBudget: 512,
    })
    expect(body.reasoning).toEqual({ max_tokens: 512 })
    // a reasoning model fixes its own temperature — sending one is a 400
    expect(body.temperature).toBeUndefined()
  })

  it('never sends the gateway thinking shape to a provider with its own dialect', () => {
    const target = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'o3-mini' }
    expect(reasoningShape(target)).toBe('effort')
    const { body } = buildOpenAiBody({
      target,
      model: target.model,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 1024,
      reasoningBudget: 512,
    })
    expect(body.reasoning).toBeUndefined()
    expect(body.reasoning_effort).toBe('low')
    // and the output cap uses the name this family requires
    expect(body.max_completion_tokens).toBe(1024)
    expect(body.max_tokens).toBeUndefined()
  })

  it('lets the reader force the thinking budget on for a model we do not know', () => {
    const target = { provider: 'custom', baseUrl: 'https://gateway.test/v1', model: 'house/thinking-model' }
    const { body } = buildOpenAiBody({
      target,
      model: target.model,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 1024,
      reasoningBudget: 256,
      support: wireSupport(target, { reasoning: true }),
    })
    expect(body.reasoning).toEqual({ max_tokens: 256 })
  })
})

describe('reading a provider refusal', () => {
  it('names the parameter the provider choked on', () => {
    const body = JSON.stringify({
      error: { message: "Invalid request: `reasoning` is not supported for this model.", code: 400 },
    })
    expect(detectRejectedParam(body, ['reasoning', 'response_format', 'temperature'])).toBe('reasoning')
  })

  it('uses the parameter field when the provider gives one', () => {
    const body = JSON.stringify({ error: { message: 'Unsupported value', param: 'max_tokens' } })
    expect(detectRejectedParam(body, ['max_tokens'])).toBe('max_tokens')
  })

  it('does not blame a parameter that was never sent', () => {
    const body = JSON.stringify({ error: { message: 'max_tokens is not supported, use max_completion_tokens' } })
    expect(detectRejectedParam(body, ['temperature'])).toBeNull()
  })

  it('tells a parameter complaint apart from a complaint about something else', () => {
    expect(looksLikeParamComplaint('Unsupported parameter: tools')).toBe(true)
    expect(looksLikeParamComplaint('use messages')).toBe(false)
  })
})

describe('the refusal ladder', () => {
  it('drops the parameter the provider refused and answers anyway', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      bodies.push(body)
      if (bodies.length === 1) {
        // the reported artefact: OpenRouter's 400 for a thinking budget the
        // routed model does not accept
        return new Response(JSON.stringify({
          error: { message: 'Invalid request: `reasoning` is not supported for this model.', code: 400 },
        }), { status: 400 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const out = await callProvider(
      // a model that DOES think out loud — so the request really did carry a
      // thinking budget, and the provider really did refuse it
      config({ model: 'deepseek/deepseek-r1' }),
      'system',
      'user',
      { jsonMode: true, forceJsonMode: true, reasoningBudget: 512 },
    )
    expect(out).toBe('ok')
    expect(bodies).toHaveLength(2)
    expect(bodies[0]?.reasoning).toEqual({ max_tokens: 512 })
    expect(bodies[1]?.reasoning).toBeUndefined()
    // the rest of the request is unchanged
    expect(bodies[1]?.response_format).toEqual({ type: 'json_object' })
  })

  it('does not send a refused parameter again on the next call', async () => {
    const target = { provider: 'custom', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' }
    noteRejectedParam(target, 'response_format')
    const { body, sent } = buildOpenAiBody({
      target,
      model: target.model,
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 512,
      jsonMode: true,
    })
    expect(body.response_format).toBeUndefined()
    expect(sent).not.toContain('response_format')
  })

  it('keeps a 400 that has nothing to do with the request shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { message: 'use messages' },
    }), { status: 400 })))
    await expect(callProvider(config(), 'system', 'user')).rejects.toMatchObject({ status: 400 })
  })
})

describe('book search', () => {
  it('finds a passage the full-text tokenizer cannot see', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-cjk-'))
    try {
      initDb(dataDir)
      getDb().replaceBookChunks('book-cjk', 'hash', [{
        section_index: 0,
        chapter: '第一章',
        chunk_index: 0,
        char_start: 0,
        char_end: 200,
        text: '李菲走进房间，看见桌上放着一封信。窗外下着雨，街道空无一人。',
      }], 200)

      // FTS5's unicode61 tokenizer treats the whole Chinese sentence as one
      // token, so the full-text search finds nothing — the substring scan
      // behind it does
      const hits = getDb().searchBookChunks('book-cjk', '李菲', 5)
      expect(hits.length).toBeGreaterThan(0)
      expect(hits[0]?.text).toContain('李菲')
    } finally {
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
