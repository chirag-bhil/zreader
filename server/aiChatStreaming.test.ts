import { afterEach, describe, expect, it, vi } from 'vitest'
import { providerChatOnce, type ToolCall } from './aiChat.ts'
import type { AiConfig } from './ai.ts'

const cfg = (): AiConfig => ({
  provider: 'custom',
  baseUrl: 'https://api.example.test/v1',
  model: 'some-model',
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

const caps = { context: 32_000, toolSupport: 'native' as const, maxOutput: 4096 }

const sse = (events: unknown[]): Response => new Response(
  events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''),
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
)

const chunk = (delta: unknown, finish: string | null = null) => ({ choices: [{ delta, finish_reason: finish }] })

afterEach(() => vi.restoreAllMocks())

describe('streamed chat turns', () => {
  it('forwards the answer as it is written and returns the assembled text', async () => {
    // the exact shape a real SSE chat stream sends, cut mid-word
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => sse([
      chunk({ role: 'assistant', content: 'The har' }),
      chunk({ content: 'bor was ' }),
      chunk({ content: 'quiet.' }),
      chunk({}, 'stop'),
      '[DONE]',
    ]))
    vi.stubGlobal('fetch', fetchMock)

    const deltas: string[] = []
    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'hi' }], false, false, 100, caps, undefined, undefined, t => deltas.push(t))

    expect(turn.content).toBe('The harbor was quiet.')
    expect(deltas).toEqual(['The har', 'bor was ', 'quiet.'])
    // it really asked for a stream
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { stream?: boolean }
    expect(body.stream).toBe(true)
  })

  it('reassembles tool calls that arrive in fragments', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search_book', arguments: '{"que' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"tide"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ]))
    vi.stubGlobal('fetch', fetchMock)

    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'hi' }], true, false, 100, caps, undefined, undefined, () => {})
    expect(turn.toolCalls).toHaveLength(1)
    expect(turn.toolCalls[0]).toMatchObject({ id: 'call_1', name: 'search_book' })
    expect((turn.toolCalls[0] as ToolCall).args).toEqual({ query: 'tide' })
  })

  it('falls back to the blocking call when a provider ignores stream:true', async () => {
    const bodies: string[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { stream?: boolean }
      bodies.push(body.stream ? 'stream' : 'plain')
      if (body.stream) {
        // a provider that answers a stream request with a normal JSON body
        return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'plain answer' } }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'still answered' } }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const deltas: string[] = []
    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'hi' }], false, false, 100, caps, undefined, undefined, t => deltas.push(t))

    expect(turn.content).toBe('still answered')
    expect(deltas).toEqual([])
    expect(bodies).toEqual(['stream', 'plain'])
  })

  it('survives a garbage line in the middle of a stream', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => sse([
      chunk({ role: 'assistant', content: 'one ' }),
      'not json at all',
      chunk({ content: 'two' }),
      '[DONE]',
    ]))
    vi.stubGlobal('fetch', fetchMock)

    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'hi' }], false, false, 100, caps, undefined, undefined, () => {})
    expect(turn.content).toBe('one two')
  })
})

// The reader's report, verbatim: six emulated tool calls in one message, the
// first object malformed. Before this, the parser returned at most ONE call and
// one bad object hid every good call — so nothing ran and this text was printed
// in the chat as the answer. It arrives here as the model's reply, so the whole
// emulated path is exercised: parse, execute, answer.
const REPORTED_TOOL_BLOB = [
  '{"tool":"search_book","args":"query":"Jase Becca Lacey Margo Quentin"}',
  '{"tool":"get_character","args":{"name":"Jase"}}',
  '{"tool":"get_character","args":{"name":"Becca"}}',
  '{"tool":"get_character","args":{"name":"Lacey"}}',
  '{"tool":"get_character","args":{"name":"Margo"}}',
  '{"tool":"get_character","args":{"name":"Quentin"}}',
].join('\n')

const emulatedCaps = { context: 32_000, toolSupport: 'emulated' as const, maxOutput: 4096 }

const plainReply = (content: string): Response => new Response(JSON.stringify({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
}), { status: 200, headers: { 'content-type': 'application/json' } })

describe('emulated tool turns (no native function calling)', () => {
  it('executes every call in the reported message instead of echoing JSON', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => plainReply(REPORTED_TOOL_BLOB))
    vi.stubGlobal('fetch', fetchMock)

    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'who is in this passage?' }], true, false, 100, emulatedCaps)

    expect(turn.toolCalls.map(c => c.name)).toEqual([
      'search_book', 'get_character', 'get_character', 'get_character', 'get_character', 'get_character',
    ])
    expect(turn.toolCalls[0]!.args).toEqual({ query: 'Jase Becca Lacey Margo Quentin' })
    expect(turn.toolCalls.slice(1).map(c => c.args.name)).toEqual(['Jase', 'Becca', 'Lacey', 'Margo', 'Quentin'])
    // the reader must never be handed the protocol
    expect(turn.content).toBe('')
    expect(turn.unreadableToolSyntax).toBe(false)
  })

  it('flags unreadable tool syntax so the loop can ask for plain text', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => plainReply('{"tool":"search_book","args":{"query":"Margo"'))
    vi.stubGlobal('fetch', fetchMock)

    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'hi' }], true, false, 100, emulatedCaps)

    expect(turn.toolCalls).toEqual([])
    expect(turn.unreadableToolSyntax).toBe(true)
    expect(turn.content).not.toContain('"tool"')
  })

  it('keeps a plain answer that merely mentions a tool name', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => plainReply('I searched for Margo and found her at the start.'))
    vi.stubGlobal('fetch', fetchMock)

    const turn = await providerChatOnce(cfg(), 'system', [{ role: 'user', content: 'hi' }], true, false, 100, emulatedCaps)

    expect(turn.toolCalls).toEqual([])
    expect(turn.content).toBe('I searched for Margo and found her at the start.')
    expect(turn.unreadableToolSyntax).toBeFalsy()
  })
})
