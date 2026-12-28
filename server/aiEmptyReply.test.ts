import { afterEach, describe, expect, it, vi } from 'vitest'
import { callProviderWithRetry, messageText, reasoningRetryCap, type AiConfig } from './ai.ts'
import { AiProviderResponseError } from './aiRuntime.ts'
import { isProviderSlow, clearProviderRateLimits } from './aiRuntime.ts'
import { HttpError } from './aiStatus.ts'

const cfg = (model: string): AiConfig => ({
  provider: 'custom',
  baseUrl: 'https://api.example.test/v1',
  model,
  apiKey: 'secret',
  promptId: 'context',
  promptCustom: '',
  translatePromptId: 'natural',
  translatePromptCustom: '',
  chatPromptCustom: '',
  summaryPromptCustom: '',
  webSearch: 'off',
  taskModels: {},
})

/** a chat-completions reply with an empty content and reasoning tokens burned */
const reasoningReply = (reasoningTokens: number, cap: number): Response => new Response(JSON.stringify({
  model: 'dots-studio/dots-3-note-preview:free',
  choices: [{ finish_reason: 'length', message: { role: 'assistant', content: null, reasoning: 'thinking…' } }],
  usage: { completion_tokens: cap, completion_tokens_details: { reasoning_tokens: reasoningTokens } },
}), { status: 200, headers: { 'content-type': 'application/json' } })

const textReply = (text: string): Response => new Response(JSON.stringify({
  model: 'dots-studio/dots-3-note-preview:free',
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }],
}), { status: 200, headers: { 'content-type': 'application/json' } })

afterEach(() => {
  vi.restoreAllMocks()
  clearProviderRateLimits()
})

/** run a call that must fail, and hand back the error with its type intact */
const mustFail = (p: Promise<unknown>): Promise<Error> =>
  p.then(() => { throw new Error('expected this call to fail') }, e => e as Error)

describe('messageText', () => {
  it('reads a plain string, an array of parts, or nothing', () => {
    expect(messageText('hello')).toBe('hello')
    expect(messageText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('ab')
    expect(messageText(['a', 'b'])).toBe('ab')
    expect(messageText(null)).toBe('')
    expect(messageText(undefined)).toBe('')
    expect(messageText({ unexpected: true })).toBe('')
  })
})

describe('reasoningRetryCap', () => {
  it('multiplies the cap but stays inside what the model can emit', () => {
    expect(reasoningRetryCap(900)).toBe(4096)
    expect(reasoningRetryCap(8192)).toBe(16_384)
    expect(reasoningRetryCap(8192, { maxOutput: 8192 })).toBe(8192)
    expect(reasoningRetryCap(1000, { maxOutput: 40_000 })).toBe(4096)
  })
})

describe('a model that runs out of room while thinking', () => {
  it('retries once with a larger cap and returns the answer', async () => {
    const caps: number[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { max_tokens: number }
      caps.push(body.max_tokens)
      // first attempt: the whole budget goes to reasoning; second: a real answer
      return caps.length === 1
        ? reasoningReply(964, body.max_tokens)
        : textReply('{"characters":[{"name":"Mira","aliases":[],"description":"Sets the lamp down.","mentioned":true}]}')
    })
    vi.stubGlobal('fetch', fetchMock)

    const out = await callProviderWithRetry(cfg('openrouter/free'), 'system', 'user', {
      maxTokens: 900, jsonMode: true, forceJsonMode: true, timeoutMs: 30_000,
    })

    expect(out).toContain('Mira')
    expect(caps).toEqual([900, 4096])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('names the cause, the reasoning cost and the model that actually answered', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { max_tokens: number }
      return reasoningReply(964, body.max_tokens)
    })
    vi.stubGlobal('fetch', fetchMock)

    const err = await mustFail(callProviderWithRetry(cfg('openrouter/free'), 'system', 'user', {
      maxTokens: 900, jsonMode: true, forceJsonMode: true, timeoutMs: 30_000,
    }))

    expect(err).toBeInstanceOf(AiProviderResponseError)
    // every fact the reader needs: what happened, how much it cost, who answered
    expect(err.message).toContain('spent the entire 4096-token output budget thinking')
    expect(err.message).toContain('964 reasoning tokens')
    expect(err.message).toContain('dots-studio/dots-3-note-preview:free')
    expect(err.message).toContain('Raise the output cap')
  })

  it('keeps a short answer when the provider truncates without reasoning', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const err = await mustFail(callProviderWithRetry(cfg('some-model'), 'system', 'user', { maxTokens: 512, timeoutMs: 20_000 }))
    expect(err.message).toContain('512-token output cap')
    // no point retrying a plain truncation at the same cap
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('reports a refusal in the model\'s own terms', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: null, refusal: 'I cannot help with that.' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const err = await mustFail(callProviderWithRetry(cfg('some-model'), 'system', 'user', { timeoutMs: 20_000 }))
    expect(err.message).toContain('refused')
    expect(err.message).not.toContain('no assistant text')
  })

  it('leaves a working provider untouched', async () => {
    const fetchMock = vi.fn(async () => textReply('a normal answer'))
    vi.stubGlobal('fetch', fetchMock)
    const out = await callProviderWithRetry(cfg('some-model'), 'system', 'user', { timeoutMs: 20_000 })
    expect(out).toBe('a normal answer')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries once when a slow provider times out, with more room the second time', async () => {
    // a provider that never answers: only its own timeout can end the call
    const timeouts: number[] = []
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      timeouts.push(1)
      init.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'TimeoutError')))
    }))
    vi.stubGlobal('fetch', fetchMock)

    const err = await mustFail(callProviderWithRetry(cfg('slow-model'), 'system', 'user', {
      timeoutMs: 60, deadlineAt: Date.now() + 5000, kind: 'test',
    }))

    // one retry was attempted (a router may pick a faster model next time) and
    // the provider is now marked slow for the rest of the session
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(err.name).toBe('TimeoutError')
    expect(isProviderSlow({ provider: 'custom', baseUrl: 'https://api.example.test/v1', model: 'slow-model' })).toBe(true)
  })

  it('still surfaces a hard provider failure unchanged', async () => {
    const fetchMock = vi.fn(async () => new Response('{"error":{"message":"bad key"}}', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    const err = await mustFail(callProviderWithRetry(cfg('some-model'), 'system', 'user', { timeoutMs: 20_000 }))
    expect(err).toBeInstanceOf(HttpError)
  })
})
