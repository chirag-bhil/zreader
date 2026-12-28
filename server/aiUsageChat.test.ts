import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callProviderWithRetry, type AiConfig } from './ai.ts'
import { runAgentChat, type ChatBook } from './aiChat.ts'
import { closeDb, getDb, initDb } from './db.ts'

/* "What the AI has used" was a half-truth: chat — usually the biggest share —
 * recorded nothing, and the Anthropic/Gemini wires threw the provider's own
 * report away. Every wire now reports, and the meter never shows a fabricated
 * zero for a provider that said nothing.
 */

const book: ChatBook = {
  id: 'book-usage',
  title: 'The Long Ferry',
  author: 'A. Writer',
  language: 'en',
  series: null,
  series_index: null,
  description: null,
}

const config: AiConfig = {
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

let dataDir = ''

afterEach(async () => {
  vi.unstubAllGlobals()
  closeDb()
  if (dataDir) await rm(dataDir, { recursive: true, force: true })
  dataDir = ''
})

const rollup = () => getDb().aiUsageRollup(0)

describe('what the AI has used', () => {
  it('records a chat turn the provider reported', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-chat-'))
    initDb(dataDir)
    getDb().insertBook({
      id: book.id, title: book.title, author: book.author,
      file: 'files/test.epub', file_mime: 'application/epub+zip',
      cover: null, cover_mime: null, size: 1, publisher: null, language: 'en',
      published_date: null, description: null, series: null, series_index: null,
      page_count: 2, favorite: 0, status: null, meta_parsed: 1,
      progress_cfi: null, progress_fraction: 0, created_at: Date.now(), updated_at: Date.now(),
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'The ferryman knew her name.' } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }), { status: 200 })))

    await runAgentChat(config, {
      book,
      context: null,
      question: 'Who waited on the slip?',
      priorMessages: [],
      allowSpoilers: false,
    }, () => {})

    const usage = rollup()
    expect(usage.requests).toBe(1)
    expect(usage.reportedCalls).toBe(1)
    expect(usage.totalTokens).toBe(120)
    expect(usage.books.some(b => b.book_id === book.id)).toBe(true)
  })

  it('records the Anthropic wire (input/output tokens)', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-anthropic-'))
    initDb(dataDir)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: 'OK' }],
      usage: { input_tokens: 11, output_tokens: 7 },
    }), { status: 200 })))

    await callProviderWithRetry({
      ...config,
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-3-5-haiku-latest',
    }, 'system', 'user', { kind: 'lookup' })

    const usage = rollup()
    expect(usage.requests).toBe(1)
    expect(usage.reportedCalls).toBe(1)
    expect(usage.promptTokens).toBe(11)
    expect(usage.completionTokens).toBe(7)
  })

  it('records the Gemini wire (usageMetadata)', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-gemini-'))
    initDb(dataDir)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'OK' }] } }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
    }), { status: 200 })))

    await callProviderWithRetry({
      ...config,
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.0-flash',
    }, 'system', 'user', { kind: 'lookup' })

    const usage = rollup()
    expect(usage.requests).toBe(1)
    expect(usage.reportedCalls).toBe(1)
    expect(usage.totalTokens).toBe(8)
  })

  it('records "reported: 0" — never a fabricated zero — when the provider says nothing', async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-usage-silent-'))
    initDb(dataDir)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'OK' } }],
    }), { status: 200 })))

    await callProviderWithRetry(config, 'system', 'user', { kind: 'lookup' })

    const usage = rollup()
    expect(usage.requests).toBe(1)
    expect(usage.reportedCalls).toBe(0)
    expect(usage.totalTokens).toBe(0)
  })
})
