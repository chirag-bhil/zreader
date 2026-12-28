import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'

/* The lookup used to see ONE tapped paragraph and nothing else — the whole
 * book was indexed in the same process, ten lines away. Now it also gets the
 * book's own passages about the word — gated by the reader's position,
 * because the index holds the WHOLE book.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  closeDb()
})

const seed = (dataDir: string) => {
  initDb(dataDir)
  const db = getDb()
  db.insertBook({
    id: 'book-1',
    title: 'The Long Ferry',
    author: 'A. Writer',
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
  db.setSetting('ai', JSON.stringify({
    provider: 'custom',
    baseUrl: 'https://gateway.test/v1',
    model: 'mock/model',
    apiKey: 'k',
  }))
  db.replaceBookChunks('book-1', 'hash', [
    {
      section_index: 0,
      chapter: 'Chapter 1 — The Crossing',
      chunk_index: 0,
      char_start: 0,
      char_end: 120,
      text: 'The ferryman waited on the slip. Margo crossed the river with him every morning.',
    },
    {
      section_index: 1,
      chapter: 'Chapter 2 — The Ending',
      chunk_index: 0,
      char_start: 0,
      char_end: 120,
      text: 'And then the ferry sank, and nobody was ever found again.',
    },
  ], 240)
}

const startApp = async () => {
  const app = express()
  app.use(express.json())
  app.use(aiRouter())
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return { server, port: (server.address() as AddressInfo).port }
}

describe('the AI lookup', () => {
  it('sends the book\'s own passages about the word', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-lookup-book-'))
    seed(dataDir)
    const bodies: string[] = []
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          word: 'ferryman',
          meaning: 'A man who rows a ferry.',
          part_of_speech: 'noun',
          context_explanation: 'He waits at the slip.',
          other_meanings: [],
          synonyms: [],
          example: 'The ferryman nodded.',
        }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ai/lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'ferryman',
          paragraph: 'The ferryman waited on the slip.',
          lang: 'en',
          book_id: 'book-1',
          currentSection: 0,
          allowSpoilers: false,
        }),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as { meaning?: string; citation?: unknown }
      expect(body.meaning).toContain('rows a ferry')
      // the book's own passage about the word is in the prompt
      expect(bodies.join('')).toContain('Margo crossed the river')
      // and the answer says where the word appears
      expect(body.citation).toMatchObject({ chapter: 'Chapter 1 — The Crossing' })
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('never sends a passage from beyond the reader\'s position', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-lookup-gate-'))
    seed(dataDir)
    const bodies: string[] = []
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ meaning: 'A man who rows a ferry.' }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ai/lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'ferryman',
          paragraph: 'The ferryman waited on the slip.',
          lang: 'en',
          book_id: 'book-1',
          currentSection: 0,
          allowSpoilers: false,
        }),
      })
      expect(response.status).toBe(200)
      // the ending must not have left the machine
      expect(bodies.join('')).not.toContain('the ferry sank')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('still answers for a book that is not indexed', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-lookup-noidx-'))
    seed(dataDir)
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ meaning: 'A man who rows a ferry.' }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ai/lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'ferryman', paragraph: 'A slip.', lang: 'en' }),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as { meaning?: string; citation?: unknown }
      expect(body.meaning).toContain('rows a ferry')
      expect(body.citation).toBeUndefined()
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
