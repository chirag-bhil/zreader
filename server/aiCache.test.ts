import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'
import { answerCacheKey, cacheAnswer, cachedAnswer } from './aiCache.ts'

/* A re-tapped word is the same question — it should not cost the reader
 * another request. And a cached answer must NEVER cross the spoiler gate.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  closeDb()
})

const seed = (dataDir: string, withIndex = true) => {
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
  if (withIndex) {
    db.replaceBookChunks('book-1', 'hash', [
      {
        section_index: 0,
        chapter: 'Chapter 1',
        chunk_index: 0,
        char_start: 0,
        char_end: 120,
        text: 'Margo crossed the river with the ferryman every morning by the river.',
      },
      {
        section_index: 1,
        chapter: 'Chapter 2',
        chunk_index: 0,
        char_start: 0,
        char_end: 120,
        text: 'And then the ferry sank, and nobody ever found the ferryman again.',
      },
    ], 240)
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

const lookup = (port: number, body: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/ai/lookup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('the answer cache', () => {
  it('opens a database that predates the cache table', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-migrate-'))
    const file = path.join(dataDir, 'zreader.db')
    // an old install: the books are there, the cache table is not
    const legacy = new DatabaseSync(file)
    legacy.exec(`
      CREATE TABLE books (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, file TEXT NOT NULL,
        file_mime TEXT, cover TEXT, cover_mime TEXT, size INTEGER NOT NULL DEFAULT 0,
        publisher TEXT, language TEXT, published_date TEXT, description TEXT,
        series TEXT, series_index INTEGER, page_count INTEGER, favorite INTEGER DEFAULT 0,
        status TEXT, meta_parsed INTEGER DEFAULT 0, progress_cfi TEXT, progress_fraction REAL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO books (id, title, file, size, created_at, updated_at)
        VALUES ('old-book', 'An old book', 'files/old.epub', 1, 1, 1);
    `)
    legacy.close()

    const db = initDb(dataDir)
    // the cache table appears, empty, and the old row is untouched
    expect(db.countAiCache('old-book')).toBe(0)
    expect(db.getBook('old-book')?.title).toBe('An old book')
    closeDb()
    await rm(dataDir, { recursive: true, force: true })
  })

  it('serves the same lookup twice without a second request', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-'))
    seed(dataDir)
    let providerCalls = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      providerCalls++
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ meaning: 'A man who rows a ferry.' }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const body = {
        text: 'ferryman',
        paragraph: 'The ferryman waited on the slip.',
        lang: 'en',
        book_id: 'book-1',
        currentSection: 0,
        allowSpoilers: false,
      }
      const first = await lookup(port, body)
      expect(first.status).toBe(200)
      const second = await lookup(port, body)
      expect(second.status).toBe(200)
      expect(providerCalls).toBe(1)
      const cached = await second.json() as { cached?: boolean; meaning?: string }
      expect(cached.cached).toBe(true)
      expect(cached.meaning).toContain('rows a ferry')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('never serves a full-book answer to a spoiler-free reader', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-gate-'))
    seed(dataDir)
    let providerCalls = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      providerCalls++
      const body = String(init.body)
      const full = body.includes('the ferry sank')
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          meaning: full ? 'The answer that saw the ending.' : 'The answer that did not.',
        }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      // first with spoilers allowed
      const full = await lookup(port, {
        text: 'ferryman', paragraph: 'The ferryman waited.', lang: 'en',
        book_id: 'book-1', currentSection: 0, allowSpoilers: true,
      })
      expect((await full.json() as { meaning: string }).meaning).toContain('saw the ending')

      // then spoiler-free: a different gate, so a different answer
      const safe = await lookup(port, {
        text: 'ferryman', paragraph: 'The ferryman waited.', lang: 'en',
        book_id: 'book-1', currentSection: 0, allowSpoilers: false,
      })
      expect((await safe.json() as { meaning: string }).meaning).toContain('did not')
      expect(providerCalls).toBe(2)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('never caches a failure', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-fail-'))
    seed(dataDir)
    let providerCalls = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      providerCalls++
      if (providerCalls === 1) {
        // a refusal the app cannot retry — it must not become the cached answer
        return new Response(JSON.stringify({ error: { message: 'the provider refuses this' } }), { status: 400 })
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ meaning: 'A man who rows a ferry.' }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const body = {
        text: 'ferryman', paragraph: 'The ferryman waited on the slip.', lang: 'en',
        book_id: 'book-1', currentSection: 0, allowSpoilers: false,
      }
      const failed = await lookup(port, body)
      expect(failed.status).toBeGreaterThanOrEqual(500)
      // the second attempt must reach the provider again
      const second = await lookup(port, body)
      expect(second.status).toBe(200)
      expect(providerCalls).toBe(2)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('gives every answer its own key', () => {
    const a = answerCacheKey(['m', 'word', 'upto:3'])
    const b = answerCacheKey(['m', 'word', 'upto:4'])
    const c = answerCacheKey(['m', 'word', 'upto:3'])
    expect(a).not.toBe(b)
    expect(a).toBe(c)
  })

  it('forgets the cache when the book is deleted', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-del-'))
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
      await lookup(port, {
        text: 'ferryman', paragraph: 'The ferryman waited on the slip.', lang: 'en',
        book_id: 'book-1', currentSection: 0, allowSpoilers: false,
      })
      expect(getDb().countAiCache('book-1')).toBe(1)
      getDb().deleteBook('book-1')
      expect(getDb().countAiCache('book-1')).toBe(0)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('keeps an answer for days — the TTL is 14 days, not 20 minutes', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-ttl-'))
    initDb(dataDir)
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      cacheAnswer('book-9', 'lookup', 'k', { meaning: 'A man who rows a ferry.' })
      // 13 days later the answer is still good — the old units bug expired
      // it after ~20 minutes and the reader paid again
      vi.setSystemTime(new Date('2026-01-14T00:00:00Z'))
      expect(cachedAnswer<{ meaning: string }>('book-9', 'lookup', 'k'))
        .toEqual({ meaning: 'A man who rows a ferry.' })
      // 20 days later it is genuinely stale
      vi.setSystemTime(new Date('2026-01-21T00:00:00Z'))
      expect(cachedAnswer('book-9', 'lookup', 'k')).toBeNull()
    } finally {
      vi.useRealTimers()
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('drops one stale answer alone — the book\'s other cached answers survive', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-cache-expiry-'))
    initDb(dataDir)
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      cacheAnswer('book-9', 'lookup', 'old', { meaning: 'the old answer' })
      vi.setSystemTime(new Date('2026-01-20T00:00:00Z'))
      cacheAnswer('book-9', 'lookup', 'fresh', { meaning: 'the fresh answer' })

      expect(cachedAnswer('book-9', 'lookup', 'old')).toBeNull()
      // the expired row is deleted, the young one untouched — wiping the
      // whole book's cache used to throw away every still-good answer
      expect(getDb().countAiCache('book-9')).toBe(1)
      expect(cachedAnswer('book-9', 'lookup', 'fresh'))
        .toEqual({ meaning: 'the fresh answer' })
    } finally {
      vi.useRealTimers()
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
