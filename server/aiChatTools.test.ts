import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runAgentChat, executeTool, type ChatBook } from './aiChat.ts'
import { getModelCaps } from './ai.ts'
import { estimateTokens, inputBudget } from './aiBudget.ts'
import { closeDb, getDb, initDb } from './db.ts'
import { AI_INDEX_FORMAT_VERSION } from './db.ts'

/* The reported failure, second half: the chat answered without using the
 * book. The cause was not the model — it was the wire: a provider that
 * refuses the tool DEFINITIONS used to cost the reader every book tool
 * ("tools-off"), so the assistant could only answer from the few passages
 * that happened to be pre-loaded. The fix downgrades native → emulated
 * (the same tools, asked for as JSON) instead of native → nothing.
 */

const book: ChatBook = {
  id: 'book-tools',
  title: 'The Long Ferry',
  author: 'A. Writer',
  language: 'en',
  series: null,
  series_index: null,
  description: null,
}

const config = {
  provider: 'custom',
  baseUrl: 'https://gateway.test/v1',
  model: 'house/model-v2',
  apiKey: 'secret',
  promptId: 'context',
  promptCustom: '',
  translatePromptId: 'natural',
  translatePromptCustom: '',
  chatPromptCustom: '',
  summaryPromptCustom: '',
  webSearch: 'off' as const,
  taskModels: {},
}

const seedBook = () => {
  initDb(dataDir)
  getDb().insertBook({
    id: book.id,
    title: book.title,
    author: book.author,
    file: 'files/test.epub',
    file_mime: 'application/epub+zip',
    cover: null,
    cover_mime: null,
    size: 1,
    publisher: null,
    language: 'en',
    published_date: null,
    description: null,
    series: null,
    series_index: null,
    page_count: 2,
    favorite: 0,
    status: null,
    meta_parsed: 1,
    progress_cfi: null,
    progress_fraction: 0,
    created_at: Date.now(),
    updated_at: Date.now(),
  })
  getDb().replaceBookChunks(book.id, 'hash', [
    {
      section_index: 0,
      chapter: 'Chapter 1 — The Crossing',
      chunk_index: 0,
      char_start: 0,
      char_end: 300,
      text: 'Margo Quentin waited on the slip at the mouth of the river. The ferryman knew her name.',
    },
    {
      section_index: 1,
      chapter: 'Chapter 2 — The Letter',
      chunk_index: 0,
      char_start: 0,
      char_end: 300,
      text: 'The letter arrived on a grey morning, addressed to nobody at all.',
    },
  ], 600)
  expect(getDb().getIndexMeta(book.id)?.format_version).toBe(AI_INDEX_FORMAT_VERSION)
}

let dataDir = ''

afterEach(async () => {
  vi.unstubAllGlobals()
  closeDb()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
  dataDir = ''
})

describe('the book tools when a provider refuses the tool definitions', () => {
  it('asks for the tools as JSON and still reads the book', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-tools-'))
    seedBook()

    const seen: Record<string, unknown>[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      seen.push(body)
      if (body.tools) {
        // the gateway takes no tool definitions
        return new Response(JSON.stringify({
          error: { message: 'This model does not support tools.', type: 'invalid_request_error' },
        }), { status: 400 })
      }
      const last = (body.messages as { role: string; content: unknown }[]).at(-1)
      const text = typeof last?.content === 'string' ? last.content : ''
      if (text.includes('[Tool result: search_book]')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Margo Quentin is the one waiting on the slip.' } }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"tool":"search_book","args":{"query":"Margo Quentin"}}' } }],
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const events: { label: string; notice?: string }[] = []
    const result = await runAgentChat(config, {
      book,
      context: null,
      question: 'Who is Margo?',
      priorMessages: [],
      allowSpoilers: true,
    }, event => { events.push({ label: event.label, notice: event.notice }) })

    expect(result.content).toContain('Margo Quentin')
    expect(result.usedTools).toBe(true)
    // the reader is told the app took a different path
    expect(events.some(e => e.notice === 'tools-emulated')).toBe(true)
    // the tool really ran against the book index
    const toolText = seen.at(-1)?.messages as { content: string }[]
    expect(JSON.stringify(toolText)).toContain('Margo Quentin waited on the slip')
  })
})

describe('what the assistant is told about its own reach', () => {
  it('says the whole book is reachable while spoiler-free stops it', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-reach-'))
    seedBook()

    const prompts: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: { role: string; content: string }[] }
      prompts.push(body.messages[0]!.content)
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'I can read the whole book.' } }],
      }), { status: 200 })
    }))

    await runAgentChat(config, {
      book,
      context: { version: 1, bookId: book.id, source: 'reader', sectionIndex: 0, totalSections: 2 },
      question: 'Can you read the whole book?',
      priorMessages: [],
      allowSpoilers: false,
    }, () => {})

    const system = prompts[0] ?? ''
    expect(system).toContain('YOUR REACH')
    expect(system).toContain('you CAN read every part of it')
    // the boundary is the READER's policy — the prompt must never teach the
    // model to answer "I cannot see the whole book"
    expect(system).not.toContain('never pretend to know later content')
    expect(system).not.toContain('your knowledge boundary')
  })
})

describe('the book outline', () => {
  it('lists the chapters with a preview', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-outline-'))
    seedBook()

    const out = await executeTool(book.id, book.title, 'list_chapters', {}, 1, true, null)
    expect(out.content).toContain('Chapter 1 — The Crossing')
    expect(out.content).toContain('Chapter 2 — The Letter')
    expect(out.content).toContain('2 chapter(s)')
  })
})

describe('a long tool conversation', () => {
  it('stays inside the model\'s window', async () => {    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-budget-'))
    seedBook()
    // a real chapter: a chapter the tool returns is up to 24 000 characters,
    // and every one of them is re-sent on the next turn
    const long = 'The ferryman waited on the slip at the mouth of the river. '.repeat(600)
    getDb().replaceBookChunks(book.id, 'hash2', [0, 1, 2, 3, 4, 5].map(index => ({
      section_index: index,
      chapter: `Chapter ${index + 1}`,
      chunk_index: 0,
      char_start: 0,
      char_end: long.length,
      text: long,
    })), long.length * 3)

    const bodies: { messages: { role: string; content: string }[] }[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        messages: { role: string; content: string }[]
        tools?: unknown[]
      }
      bodies.push(body)
      const native = Array.isArray(body.tools) && body.tools.length > 0
      // how many chapters the model has read so far
      const reads = (JSON.stringify(body.messages).match(/"read_chapter"/g) ?? []).length
      if (reads >= 8) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'That is what the chapters say.' } }],
        }), { status: 200 })
      }
      if (native) {
        return new Response(JSON.stringify({
          choices: [{ message: {
            content: '',
            tool_calls: [{
              id: `call_${reads}`,
              type: 'function',
              function: { name: 'read_chapter', arguments: JSON.stringify({ chapter: String(reads + 1) }) },
            }],
          } }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: `{"tool":"read_chapter","args":{"chapter":"${reads + 1}"}}` } }],
      }), { status: 200 })
    }))

    const result = await runAgentChat(config, {
      book,
      context: null,
      question: 'Read chapters 1, 2 and 3 and tell me what happens.',
      priorMessages: [],
      allowSpoilers: true,
    }, () => {})

    expect(result.content).toBeTruthy()
    expect(bodies.length).toBeGreaterThan(2)
    // every request must leave room for the answer inside the model's window
    const caps = getModelCaps(config.model, config.provider, undefined, config.baseUrl)
    const budget = inputBudget(caps).maxInputTokens
    for (const body of bodies) {
      const size = estimateTokens(body.messages.map(m => m.content ?? '').join('\n'))
      expect(size).toBeLessThanOrEqual(budget)
    }
  })
})

describe('the tool loop budget', () => {
  it('ends with a real answer when the loop runs out, not the model\'s last interlude', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-loop-'))
    seedBook()

    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls++
      const body = JSON.parse(String(init.body)) as {
        tools?: unknown[]
        messages: { role: string; content: unknown }[]
      }
      const system = typeof body.messages[0]?.content === 'string' ? body.messages[0].content : ''
      // the forced final call carries no tools and the FORCE_FINAL instruction
      if (!body.tools?.length && system.includes('book tools have already been used')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'The gathered passages say the ferryman knew her name.' } }],
        }), { status: 200 })
      }
      // every turn: more tool requests, each with interlude text in front
      return new Response(JSON.stringify({
        choices: [{ message: {
          content: `Let me check the book (step ${calls})…`,
          tool_calls: [{
            id: `call_${calls}`,
            type: 'function',
            function: { name: 'search_book', arguments: JSON.stringify({ query: `unique query ${calls}` }) },
          }],
        } }],
      }), { status: 200 })
    }))

    const notices: string[] = []
    const result = await runAgentChat(config, {
      book,
      context: null,
      question: 'Compare everything.',
      priorMessages: [],
      allowSpoilers: true,
    }, e => { if (e.notice) notices.push(e.notice) })

    expect(result.usedTools).toBe(true)
    // the loop exhausted on tool calls; the reader gets the forced final
    // answer — the "Let me check…" interludes must never become the reply
    expect(result.content).toContain('the ferryman knew her name')
    expect(result.content).not.toContain('Let me check')
    expect(notices).not.toContain('no-answer')
  })
})
