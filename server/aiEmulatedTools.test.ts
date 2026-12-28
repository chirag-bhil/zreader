import { describe, expect, it } from 'vitest'
import { jsonObjectsIn, looksLikeToolSyntax, normalizeToolName, parseEmulatedToolCalls, stripToolSyntax } from './aiEmulatedTools.ts'

// The reader's report, verbatim: a model asked for six tools, the first object
// was malformed, and the whole block showed up in the chat as the answer.
const REPORTED = `{"tool":"search_book","args":"query":"Jase Becca Lacey Margo Quentin"}
{"tool":"get_character","args":{"name":"Jase"}}
{"tool":"get_character","args":{"name":"Becca"}}
{"tool":"get_character","args":{"name":"Lacey"}}
{"tool":"get_character","args":{"name":"Margo"}}
{"tool":"get_character","args":{"name":"Quentin"}}`

describe('emulated tool parsing', () => {
  it('reads every call in the reported message, malformed first object included', () => {
    const { calls } = parseEmulatedToolCalls(REPORTED)
    expect(calls.map(c => c.name)).toEqual([
      'search_book', 'get_character', 'get_character', 'get_character', 'get_character', 'get_character',
    ])
    expect(calls[0]!.args).toEqual({ query: 'Jase Becca Lacey Margo Quentin' })
    expect(calls.slice(1).map(c => c.args.name)).toEqual(['Jase', 'Becca', 'Lacey', 'Margo', 'Quentin'])
  })

  it('never lets that message become the visible answer', () => {
    const { text } = parseEmulatedToolCalls(REPORTED)
    expect(text).toBe('')
    expect(looksLikeToolSyntax(REPORTED)).toBe(true)
    expect(stripToolSyntax(REPORTED)).toBe('')
  })

  it('keeps the prose and drops only the calls', () => {
    const mixed = `Let me look those up.
{"tool":"get_character","args":{"name":"Margo"}}
Then I will answer.`
    const { calls, text } = parseEmulatedToolCalls(mixed)
    expect(calls).toHaveLength(1)
    expect(text).toBe('Let me look those up.\n\nThen I will answer.')
  })

  it('accepts fenced json, several objects inside one fence', () => {
    const fenced = '```json\n{"tool":"read_chapter","args":{"chapter":"Chapter 3"}}\n{"tool":"get_character","args":{"name":"Quentin"}}\n```'
    const { calls } = parseEmulatedToolCalls(fenced)
    expect(calls.map(c => [c.name, c.args])).toEqual([
      ['read_chapter', { chapter: 'Chapter 3' }],
      ['get_character', { name: 'Quentin' }],
    ])
  })

  it('accepts the OpenAI envelope and Anthropic-style input', () => {
    const openai = '{"function":{"name":"search_book","arguments":"{\\"query\\":\\"the rope\\"}"}}'
    expect(parseEmulatedToolCalls(openai).calls[0]).toMatchObject({ name: 'search_book', args: { query: 'the rope' } })
    const anthropic = '{"type":"tool_use","name":"get_character","input":{"name":"Jase"}}'
    expect(parseEmulatedToolCalls(anthropic).calls[0]).toMatchObject({ name: 'get_character', args: { name: 'Jase' } })
    const nested = '{"tool":{"name":"read_more_context","args":{}}}'
    expect(parseEmulatedToolCalls(nested).calls[0]).toMatchObject({ name: 'read_more_context' })
  })

  it('recovers a bare value and flat arguments instead of losing the call', () => {
    expect(parseEmulatedToolCalls('{"tool":"get_character","args":"Margo"}').calls[0]).toMatchObject({ name: 'get_character', args: { name: 'Margo' } })
    expect(parseEmulatedToolCalls('{"tool":"search_book","args":"query":"Jase and Margo"}').calls[0]!.args).toEqual({ query: 'Jase and Margo' })
    expect(parseEmulatedToolCalls('{"tool":"search_book","query":"the rope"}').calls[0]!.args).toEqual({ query: 'the rope' })
  })

  it('accepts bare tool names and normalises spellings', () => {
    expect(parseEmulatedToolCalls('get_character').calls).toHaveLength(1)
    expect(parseEmulatedToolCalls('read_more_context\nread_more_context').calls).toHaveLength(1)
    expect(normalizeToolName('Search_Book')).toBe('search_book')
    expect(normalizeToolName('getcharacter')).toBe('get_character')
    expect(normalizeToolName('Margo')).toBeNull()
  })

  it('de-duplicates repeats and caps a runaway turn', () => {
    const repeated = Array.from({ length: 20 }, () => '{"tool":"read_more_context","args":{}}').join('\n')
    expect(parseEmulatedToolCalls(repeated).calls).toHaveLength(1)
    const many = Array.from({ length: 12 }, (_v, i) => `{"tool":"search_book","args":{"query":"q${i}"}}`).join('\n')
    expect(parseEmulatedToolCalls(many).calls).toHaveLength(8)
  })

  it('reports unreadable tool syntax instead of pretending it is prose', () => {
    const broken = '{"tool":"search_book","args":{"query":"Margo"'
    const parsed = parseEmulatedToolCalls(broken)
    expect(parsed.calls).toEqual([])
    expect(parsed.unreadable).toBe(1)
    const unknown = '{"tool":"delete_book","args":{"id":"1"}}'
    expect(parseEmulatedToolCalls(unknown).unreadable).toBe(1)
  })

  it('leaves ordinary prose alone', () => {
    const prose = 'Becca is Margo\u2019s friend, and Quentin is the one telling the story.'
    expect(parseEmulatedToolCalls(prose).calls).toEqual([])
    expect(parseEmulatedToolCalls(prose).text).toBe(prose)
    expect(looksLikeToolSyntax(prose)).toBe(false)
    expect(stripToolSyntax(prose)).toBe(prose)
  })

  it('scans objects without being fooled by braces inside strings', () => {
    const text = '{"tool":"search_book","args":{"query":"a } brace"}}\n{"tool":"read_more_context","args":{}}'
    expect(jsonObjectsIn(text)).toHaveLength(2)
    expect(parseEmulatedToolCalls(text).calls.map(c => c.name)).toEqual(['search_book', 'read_more_context'])
  })
})
