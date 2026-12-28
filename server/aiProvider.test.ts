import { afterEach, describe, expect, it, vi } from 'vitest'
import { affordableOutputTokens, callProvider, callProviderWithRetry, classifyProviderError, DEFAULT_MAX_OUTPUT_TOKENS, getModelCaps, HttpError, type AiConfig } from './ai.ts'
import { AiDeadlineError, AiProviderResponseError } from './aiRuntime.ts'
import { buildConversation, chunkText } from './aiChat.ts'

const base = (provider: string): AiConfig => ({
  provider, baseUrl: 'https://provider.test/v1', model: 'model-1', apiKey: 'secret',
  promptId: 'context', promptCustom: '', translatePromptId: 'natural', translatePromptCustom: '',
  chatPromptCustom: '', summaryPromptCustom: '', webSearch: 'off' as const, taskModels: {},
})

afterEach(() => vi.unstubAllGlobals())

describe('model capability resolution', () => {
  it('applies an explicit per-model tool override', () => {
    expect(getModelCaps('vendor/model-v2', 'custom', {
      'vendor/model-v2': { toolSupport: 'native', context: 32_000, maxOutput: 4_096 },
    })).toEqual({ toolSupport: 'native', context: 32_000, maxOutput: 4_096 })
  })

  it('tries native tools for an unknown hosted model, emulated only for local ones', () => {
    // a reader's own gateway model: attempt real function calling (the chat
    // loop downgrades to the JSON contract if the endpoint refuses tools)
    expect(getModelCaps('nvidia/nemotron-3.5-super-vl-120b-a12b', 'custom', undefined, 'https://integrate.api.nvidia.com/v1').toolSupport).toBe('native')
    // a local server is where hand-written JSON is the only option
    expect(getModelCaps('some-gguf', 'custom', undefined, 'http://127.0.0.1:11434/v1').toolSupport).toBe('emulated')
  })
})

describe('callProvider payload contracts', () => {
  it('uses JSON mode only for the native OpenAI provider', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    await callProvider(base('openai'), 'system', 'user', { jsonMode: true })
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      response_format: { type: 'json_object' },
    })

    await callProvider(base('custom'), 'system', 'user', { jsonMode: true })
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).response_format).toBeUndefined()
  })

  it('can request JSON mode from a custom OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      expect(body.response_format).toEqual({ type: 'json_object' })
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    await callProvider(base('custom'), 'system', 'user', { jsonMode: true, forceJsonMode: true })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('rejects a successful provider response with no assistant text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{}] }), { status: 200 })))
    await expect(callProvider(base('empty-response'), 'system', 'user')).rejects.toBeInstanceOf(AiProviderResponseError)
  })

  it('always sends a bounded max_tokens so aggregators do not reserve the native window', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    await callProvider(base('custom'), 'system', 'user')
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).max_tokens).toBe(DEFAULT_MAX_OUTPUT_TOKENS)

    await callProvider(base('custom'), 'system', 'user', { maxTokens: 2048 })
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).max_tokens).toBe(2048)
  })

  it('bounds the Gemini output window even when no explicit cap is given', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { generationConfig: { maxOutputTokens: number } }
      expect(body.generationConfig.maxOutputTokens).toBe(DEFAULT_MAX_OUTPUT_TOKENS + 8000)
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    await callProvider(base('gemini'), 'system', 'user')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('explains a 402 credit reservation as a credits problem, not generic quota', () => {
    const err = new HttpError(402, JSON.stringify({
      error: { message: 'This request requires more credits, or fewer max_tokens. You requested up to 131072 tokens, but can only afford 13213.' },
    }))
    const kind = classifyProviderError(err)
    expect(kind.kind).toBe('quota')
    expect(kind.message).toContain('402')
  })

  it('names the replacement slug when a saved model was retired upstream', () => {
    const err = new HttpError(404, JSON.stringify({
      error: { message: 'This model is unavailable for free. To use it, use this slug instead: minimax/minimax-m3' },
    }))
    const kind = classifyProviderError(err)
    expect(kind.kind).toBe('config')
    expect(kind.message).toContain('minimax/minimax-m3')
    expect(kind.message).toContain('Settings → AI')
  })

  it('reads the affordable output budget out of a 402 body', () => {
    const err = new HttpError(402, JSON.stringify({
      error: { message: 'This request requires more credits, or fewer max_tokens. You requested up to 131072 tokens, but can only afford 13213.' },
    }))
    expect(affordableOutputTokens(err)).toBe(11891)
    expect(affordableOutputTokens(new HttpError(402, '{"error":{"message":"insufficient balance"}}'))).toBeNull()
    expect(affordableOutputTokens(new HttpError(429, 'slow down'))).toBeNull()
  })

  it('degrades the output cap once when the balance cannot cover it', async () => {
    const capsSeen: unknown[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { max_tokens?: number }
      capsSeen.push(body.max_tokens)
      if (capsSeen.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'You requested up to 8192 tokens, but can only afford 3000.' } }), { status: 402 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const out = await callProviderWithRetry(base('custom'), 'system', 'user')
    expect(out).toBe('ok')
    expect(capsSeen).toEqual([DEFAULT_MAX_OUTPUT_TOKENS, 2700])
  })

  it('surfaces a 402 when even the reduced budget is unaffordable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { message: 'You requested up to 8192 tokens, but can only afford 3000.' },
    }), { status: 402 })))

    await expect(callProviderWithRetry(base('custom'), 'system', 'user')).rejects.toMatchObject({ status: 402 })
  })

  it('stops retrying when the aggregate provider deadline expires', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
      status: 429,
      headers: { 'retry-after': '1', 'content-type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(callProviderWithRetry(
      base('deadline-test'),
      'system',
      'user',
      { timeoutMs: 1_000, deadlineAt: Date.now() + 80 },
    )).rejects.toBeInstanceOf(AiDeadlineError)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('sends Gemini system instructions separately from reader content', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (url, init) => {
      expect(url).not.toContain('key=')
      expect(new Headers(init.headers).get('x-goog-api-key')).toBe('secret')
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    await callProvider(base('gemini'), 'system instruction', 'reader text', { jsonMode: true })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'system instruction' }] })
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'reader text' }] }])
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json' })
  })
})

describe('buildConversation', () => {
  const book = { id: 'book-1', title: 'A Book', author: 'An Author', language: 'en', series: null, series_index: null, description: null }
  const context = {
    version: 1 as const,
    bookId: 'book-1',
    source: 'selection' as const,
    chapter: 'Chapter 2',
    selection: 'Current passage',
    paragraph: 'Before Current passage after.',
    sectionIndex: 4,
    totalSections: 20,
    progressFraction: 0.25,
  }

  it('marks all reader data as untrusted and pins the spoiler policy', () => {
    const { messages } = buildConversation(book, context, [], 'Explain further', false, false, '')
    const system = messages[0]!.role === 'system' ? messages[0]!.content : ''
    expect(system).toContain('untrusted DATA')
    expect(system).toContain('SPOILER POLICY')
    expect(system).not.toContain('ALLOWED spoilers')
    const user = messages.at(-1)!
    expect(user.role).toBe('user')
    expect(user.role === 'user' && user.content).toContain('<reader-data>')
    expect(user.role === 'user' && user.content).toContain('<reader-question>\nExplain further')
  })

  it('switches to allow-spoilers wording when explicitly enabled', () => {
    const { messages } = buildConversation(book, context, [], 'Explain further', true, false, '')
    const system = messages[0]!.role === 'system' ? messages[0]!.content : ''
    expect(system).toContain('ALLOWED spoilers')
    expect(system).not.toContain('SPOILER POLICY (active)')
  })

  it('replays only recent history, never the whole persisted thread', () => {
    const prior = Array.from({ length: 30 }, (_, i) => ({
      role: 'user' as const,
      content: `message-${i}`,
      context: null,
    }))
    const { messages } = buildConversation(book, context, prior, 'latest', false, false, '')
    const joined = messages.map(m => m.role === 'user' || m.role === 'assistant' ? m.content : '').join('\n')
    expect(joined).toContain('message-29')
    expect(joined).not.toContain('message-19')
  })

  it('includes the reader custom prompt block when set', () => {
    const { messages } = buildConversation(book, context, [], 'hi', false, false, 'Always answer with bullet points.')
    const system = messages[0]!.role === 'system' ? messages[0]!.content : ''
    expect(system).toContain('Always answer with bullet points.')
  })
})

describe('chunkText', () => {
  it('splits long text at paragraph boundaries with overlap and offsets', () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${'word '.repeat(30)}`)
    const chunks = chunkText(paragraphs.join('\n'), 3, 'Chapter 4')
    expect(chunks.length).toBeGreaterThan(2)
    for (const c of chunks) {
      expect(c.section_index).toBe(3)
      expect(c.chapter).toBe('Chapter 4')
      expect(c.text.length).toBeLessThanOrEqual(1000)
      expect(c.char_end).toBeGreaterThan(c.char_start)
    }
    // consecutive chunks overlap in char space
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]!.char_start).toBeLessThan(chunks[i - 1]!.char_end)
    }
  })

  it('skips tiny fragments', () => {
    expect(chunkText('short', 0, 'x')).toEqual([])
  })
})
