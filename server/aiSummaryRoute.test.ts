import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'

/* The reported leak, proven at the wire: "Summarize book" sent the ending
 * to the provider and showed it, even with spoilers off. The server owns the
 * text now, so these tests watch what actually leaves the machine.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  closeDb()
})

const ENDING = 'And then the ferry sank, and nobody was ever found again.'

const seedBook = (dataDir: string, withIndex: boolean) => {
  initDb(dataDir)
  const db = getDb()
  db.insertBook({
    id: 'book-sum',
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
    page_count: 3,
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
  if (withIndex) {
    db.replaceBookChunks('book-sum', 'hash', [
      { section_index: 0, chapter: 'Chapter 1', chunk_index: 0, char_start: 0, char_end: 90, text: 'Margo waited on the slip at the mouth of the river.' },
      { section_index: 1, chapter: 'Chapter 2', chunk_index: 0, char_start: 0, char_end: 90, text: 'The letter arrived on a grey morning, addressed to nobody at all.' },
      { section_index: 2, chapter: 'Chapter 3', chunk_index: 0, char_start: 0, char_end: 90, text: ENDING },
    ], 270)
  }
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

describe('the summary route', () => {
  it('never sends a section the reader has not reached', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-sum-route-'))
    seedBook(dataDir, true)
    const bodies: string[] = []
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      // only the PROVIDER call is captured — the test's own call to the app
      // must reach the real server
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ summary: 'Margo waited.', keyPoints: [], characters: [], themes: [] }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ai/summarize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          book_id: 'book-sum',
          scope: 'book',
          currentSection: 1,
          allowSpoilers: false,
        }),
      })
      expect(response.status).toBe(200)
      const body = await response.text()
      expect(body).toContain('Margo waited')
      // the ending must not have left the machine
      expect(bodies.join('')).not.toContain('the ferry sank')
      // and the answer says what it covered
      expect(JSON.parse(body).sectionsUsed).toEqual([1, 2])
      expect(JSON.parse(body).totalSections).toBe(3)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('sends the whole book when the reader allows spoilers', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-sum-route-full-'))
    seedBook(dataDir, true)
    const bodies: string[] = []
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      bodies.push(String(init.body))
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ summary: 'The whole story.', keyPoints: [], characters: [], themes: [] }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ai/summarize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          book_id: 'book-sum',
          scope: 'book',
          currentSection: 0,
          allowSpoilers: true,
        }),
      })
      expect(response.status).toBe(200)
      expect(bodies.join('')).toContain('the ferry sank')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('refuses an unverifiable blob in spoiler-free mode', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-sum-route-blob-'))
    seedBook(dataDir, false)
    const realFetch = globalThis.fetch
    let providerCalls = 0
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      providerCalls++
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { server, port } = await startApp()
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ai/summarize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          book_id: 'book-sum',
          scope: 'book',
          text: `Margo waited on the slip. ${ENDING}`,
          allowSpoilers: false,
        }),
      })
      expect(response.status).toBe(409)
      // nothing was sent to the provider
      expect(providerCalls).toBe(0)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
