import { afterEach, describe, expect, it, vi } from 'vitest'
import { emulatedHistoryText, providerChatOnce, providerChatWithRetry, type ChatMessage } from './aiChat.ts'
import type { AiConfig } from './ai.ts'
import { AiProviderResponseError } from './aiRuntime.ts'

const base = (provider: string): AiConfig => ({
  provider, baseUrl: 'https://provider.test/v1', model: 'model-1', apiKey: 'secret',
  promptId: 'context', promptCustom: '', translatePromptId: 'natural', translatePromptCustom: '',
  chatPromptCustom: '', summaryPromptCustom: '', webSearch: 'off' as const, taskModels: {},
})

const history = (calls: { id: string; name: string }[]): ChatMessage[] => {
  const toolTurns: ChatMessage[] = calls.map((c, i) => ({
    role: 'tool' as const,
    toolCallId: c.id,
    name: c.name,
    content: i === 0 ? 'passage one' : 'passage two',
  }))
  return [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'who is Zala?' },
    { role: 'assistant', content: '', toolCalls: calls.map(c => ({ ...c, args: { query: 'Zala' } })) },
    ...toolTurns,
  ]
}

afterEach(() => vi.unstubAllGlobals())

describe('providerChatOnce wire formats', () => {
  it('groups parallel tool results into one Anthropic user turn', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'Zala is the ferryman.' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await providerChatOnce(base('anthropic'), 'system', history([
      { id: 'call_1', name: 'search_book' },
      { id: 'call_2', name: 'search_book' },
    ]), true, false, undefined, { context: 200_000, toolSupport: 'native', maxOutput: 8192 })
    expect(result.content).toBe('Zala is the ferryman.')

    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as {
      messages: { role: string; content: { type?: string }[] }[]
    }
    const toolTurns = body.messages.filter(m => m.role === 'user'
      && Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result'))
    expect(toolTurns).toHaveLength(1)
    expect(toolTurns[0]!.content).toHaveLength(2)
  })

  it('preserves Gemini function-call ids from the provider', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{
        functionCall: { id: 'gemini-call-1', name: 'search_book', args: { query: 'Zala' } },
        thoughtSignature: 'signed-turn',
      }] } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await providerChatOnce(
      base('gemini'),
      'system',
      [{ role: 'user', content: 'Who is Zala?' }],
      true,
      false,
      undefined,
      { context: 200_000, toolSupport: 'native', maxOutput: 8192 },
    )

    expect(result.toolCalls).toHaveLength(1)
    expect(result.toolCalls[0]).toMatchObject({
      providerCallId: 'gemini-call-1',
      thoughtSignature: 'signed-turn',
    })
  })

  it('matches Gemini function responses to parallel provider call ids', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Zala is the ferryman.' }] } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const geminiHistory: ChatMessage[] = [
      { role: 'user', content: 'Who is Zala?' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'internal-1', providerCallId: 'gemini-call-1', name: 'search_book', args: { query: 'Zala' }, thoughtSignature: 'signature-1' },
          { id: 'internal-2', providerCallId: 'gemini-call-2', name: 'read_chapter', args: { section_index: 1 } },
        ],
      },
      { role: 'tool', toolCallId: 'internal-1', providerCallId: 'gemini-call-1', name: 'search_book', content: 'passage one' },
      { role: 'tool', toolCallId: 'internal-2', providerCallId: 'gemini-call-2', name: 'read_chapter', content: 'chapter text' },
    ]

    await providerChatOnce(
      base('gemini'),
      'system',
      geminiHistory,
      true,
      false,
      undefined,
      { context: 200_000, toolSupport: 'native', maxOutput: 8192 },
    )

    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as {
      contents: { role: string; parts: Record<string, Record<string, unknown>>[] }[]
    }
    const modelCalls = body.contents.find(content => content.role === 'model')?.parts
      .map(part => part.functionCall)
    const responses = body.contents.filter(content => content.role === 'user').slice(1)
      .flatMap(content => content.parts.map(part => part.functionResponse))
    expect(modelCalls).toEqual([
      { name: 'search_book', args: { query: 'Zala' }, id: 'gemini-call-1' },
      { name: 'read_chapter', args: { section_index: 1 }, id: 'gemini-call-2' },
    ])
    expect(responses).toEqual([
      { name: 'search_book', response: { result: 'passage one' }, id: 'gemini-call-1' },
      { name: 'read_chapter', response: { result: 'chapter text' }, id: 'gemini-call-2' },
    ])
    // parallel results ride in ONE user turn — the API rejects them as
    // separate sequential user turns (the alternation rule)
    const responseTurns = body.contents.filter(content => content.role === 'user').slice(1)
    expect(responseTurns).toHaveLength(1)
    expect(responseTurns[0]!.parts).toHaveLength(2)
    expect(body.contents.find(content => content.role === 'model')?.parts[0]?.thoughtSignature)
      .toBe('signature-1')
  })

  it('recognizes plain repeated tool names from small text models', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'read_chapter\nread_chapter' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await providerChatOnce(
      base('custom'),
      'system',
      [{ role: 'user', content: 'What happened so far?' }],
      true,
      false,
      undefined,
      { context: 8192, toolSupport: 'emulated', maxOutput: 2048 },
    )

    expect(result.toolCalls).toHaveLength(1)
    expect(result.toolCalls[0]).toMatchObject({ name: 'read_chapter', args: {} })
  })

  it('falls back to the Anthropic endpoint for OpenCode chat models', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/chat/completions')) return new Response(JSON.stringify({ error: { message: 'use messages' } }), { status: 400 })
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'OpenCode answered.' }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const cfg = { ...base('opencode'), baseUrl: 'https://opencode.ai/zen/go/v1' }
    const result = await providerChatWithRetry(
      cfg,
      'system',
      [{ role: 'user', content: 'hello' }],
      false,
      false,
      undefined,
      { context: 8192, toolSupport: 'emulated', maxOutput: 2048 },
    )

    expect(result.content).toBe('OpenCode answered.')
    expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([
      'https://opencode.ai/zen/go/v1/chat/completions',
      'https://opencode.ai/zen/go/v1/messages',
    ])
  })

  it('rejects a successful chat response with neither text nor a tool call', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{}] }), { status: 200 })))
    await expect(providerChatOnce(
      base('custom'),
      'system',
      [{ role: 'user', content: 'hello' }],
      false,
      false,
    )).rejects.toBeInstanceOf(AiProviderResponseError)
  })

  it('does not parse emulated tool text when the model is explicitly tool-free', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'read_chapter' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await providerChatOnce(
      base('custom'),
      'system',
      [{ role: 'user', content: 'What happened so far?' }],
      true,
      false,
      undefined,
      { context: 8192, toolSupport: 'none', maxOutput: 2048 },
    )

    expect(result.toolCalls).toHaveLength(0)
    expect(result.content).toBe('read_chapter')
  })

  it('sends plain-text history for OpenAI-compatible gateways without tool support', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'done' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(base('custom'), 'system', history([
      { id: 'call_1', name: 'search_book' },
      { id: 'call_2', name: 'search_book' },
    ]), true, false, undefined, { context: 8192, toolSupport: 'emulated', maxOutput: 2048 })

    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as {
      messages: { role: string; content: unknown; tool_calls?: unknown[] }[]
      max_tokens?: number
    }
    expect(body.messages.some(m => m.role === 'tool' || m.tool_calls)).toBe(false)
    const userTurn = body.messages.find(m => m.role === 'user')
    expect(String(userTurn?.content)).toContain('passage one')
    expect(String(userTurn?.content)).toContain('passage two')
  })

  it('always sends max_tokens on chat turns — an omitted cap 402s on OpenRouter', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'hi' } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(base('custom'), 'system', [{ role: 'user', content: 'hello' }], false, false)
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body)).max_tokens).toBe(8192)

    await providerChatOnce(base('custom'), 'system', [{ role: 'user', content: 'hello' }], false, false, 1024)
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1].body)).max_tokens).toBe(1024)
  })
})

// A reader configures a provider by pasting a base URL. Everything below is
// the same config with a different pasted URL — the endpoint and the wire
// format must both follow the URL, not the (frequently wrong) preset.
describe('base-URL driven endpoints', () => {
  const cfg = (baseUrl: string, provider = 'custom'): AiConfig => ({ ...base(baseUrl), provider, baseUrl })

  const openAiReply = () => new Response(JSON.stringify({
    choices: [{ message: { content: 'ok' } }],
  }), { status: 200 })

  it('adds the version segment a bare known host needs', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => openAiReply())
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(cfg('https://api.deepseek.com'), 'system', [{ role: 'user', content: 'hi' }], false, false)
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.deepseek.com/v1/chat/completions')
  })

  it('does not double the path when a full endpoint was pasted', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => openAiReply())
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(
      cfg('https://api.deepseek.com/v1/chat/completions'),
      'system', [{ role: 'user', content: 'hi' }], false, false,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.deepseek.com/v1/chat/completions')
  })

  it('speaks the Anthropic wire for an Anthropic base URL on a Custom config', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'ok' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(
      cfg('https://api.anthropic.com'),
      'system', [{ role: 'user', content: 'hi' }], false, false,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.anthropic.com/v1/messages')
    // Anthropic auth header, not Bearer — proves the Anthropic branch ran
    const headers = fetchMock.mock.calls[0]![1].headers as Record<string, string>
    expect(headers['x-api-key']).toBe('secret')
  })

  it('reads an /anthropic path hint on an unknown host', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'ok' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(
      cfg('https://proxy.example.com/anthropic/v1'),
      'system', [{ role: 'user', content: 'hi' }], false, false,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe('https://proxy.example.com/anthropic/v1/messages')
  })

  it('uses the Gemini generate endpoint for a Gemini base URL on a Custom config', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(
      cfg('https://generativelanguage.googleapis.com'),
      'system', [{ role: 'user', content: 'hi' }], false, false,
    )
    expect(fetchMock.mock.calls[0]![0])
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/model-1:generateContent')
  })

  it('leaves an unknown custom gateway exactly as typed', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => openAiReply())
    vi.stubGlobal('fetch', fetchMock)

    await providerChatOnce(
      cfg('http://myserver.lan/ai'),
      'system', [{ role: 'user', content: 'hi' }], false, false,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe('http://myserver.lan/ai/chat/completions')
  })
})

describe('emulatedHistoryText', () => {
  it('renders tool activity as readable text with no native structs', () => {
    const text = emulatedHistoryText(history([
      { id: 'call_1', name: 'search_book' },
    ]).slice(0, 4))
    expect(text).toContain('Reader: who is Zala?')
    expect(text).toContain('Tool call: search_book')
    expect(text).toContain('Tool result: search_book')
    expect(text).toContain('passage one')
    expect(text).not.toContain('tool_call_id')
  })
})
