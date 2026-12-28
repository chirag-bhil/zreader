import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'

/* A re-translated passage is the same question — it should not cost the
 * reader another request. Translate was the one AI feature with no cache.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  closeDb()
})

const startApp = async () => {
  const app = express()
  app.use(express.json())
  app.use(aiRouter())
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  return { server, port: (server.address() as AddressInfo).port }
}

const translate = (port: number, body: Record<string, unknown>) => fetch(`http://127.0.0.1:${port}/ai/translate`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('the translate answer cache', () => {
  it('serves the same passage twice without a second request', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-translate-cache-'))
    initDb(dataDir)
    getDb().insertBook({
      id: 'book-1', title: 'The Long Ferry', author: 'A. Writer',
      file: 'files/test.epub', file_mime: 'application/epub+zip',
      cover: null, cover_mime: null, size: 1, publisher: null, language: 'en',
      published_date: null, description: null, series: null, series_index: null,
      page_count: 2, favorite: 0, status: null, meta_parsed: 1,
      progress_cfi: null, progress_fraction: 0, created_at: Date.now(), updated_at: Date.now(),
    })
    getDb().setSetting('ai', JSON.stringify({
      provider: 'custom',
      baseUrl: 'https://gateway.test/v1',
      model: 'mock/model',
      apiKey: 'k',
    }))
    let providerCalls = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      providerCalls++
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ translation: 'Le ferry attend sur le quai.' }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      const body = { text: 'The ferry waited on the slip.', from: 'en', to: 'fr', book_id: 'book-1' }
      const first = await translate(port, body)
      expect(first.status).toBe(200)
      const second = await translate(port, body)
      expect(second.status).toBe(200)
      expect(providerCalls).toBe(1)
      const cached = await second.json() as { cached?: boolean; translated?: string }
      expect(cached.cached).toBe(true)
      expect(cached.translated).toContain('Le ferry')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('answers a different language or text from the provider', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-translate-key-'))
    initDb(dataDir)
    getDb().insertBook({
      id: 'book-1', title: 'The Long Ferry', author: 'A. Writer',
      file: 'files/test.epub', file_mime: 'application/epub+zip',
      cover: null, cover_mime: null, size: 1, publisher: null, language: 'en',
      published_date: null, description: null, series: null, series_index: null,
      page_count: 2, favorite: 0, status: null, meta_parsed: 1,
      progress_cfi: null, progress_fraction: 0, created_at: Date.now(), updated_at: Date.now(),
    })
    getDb().setSetting('ai', JSON.stringify({
      provider: 'custom',
      baseUrl: 'https://gateway.test/v1',
      model: 'mock/model',
      apiKey: 'k',
    }))
    let providerCalls = 0
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init)
      providerCalls++
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ translation: 'ok' }) } }],
      }), { status: 200 })
    }))
    const { server, port } = await startApp()
    try {
      await translate(port, { text: 'The ferry waited.', from: 'en', to: 'fr', book_id: 'book-1' })
      await translate(port, { text: 'The ferry waited.', from: 'en', to: 'de', book_id: 'book-1' })
      await translate(port, { text: 'A different sentence.', from: 'en', to: 'fr', book_id: 'book-1' })
      expect(providerCalls).toBe(3)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
