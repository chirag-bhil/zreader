import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { aiRouter } from './ai.ts'
import { closeDb, getDb, initDb } from './db.ts'

afterEach(() => closeDb())

describe('AI chat streaming', () => {
  it('completes a normal request instead of treating body completion as an abort', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-stream-'))
    const provider = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* consume request body */ }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{
          message: { role: 'assistant', content: 'The harbor was quiet.' },
          finish_reason: 'stop',
        }],
      }))
    })
    const providerServer = await new Promise<http.Server>((resolve) => {
      provider.listen(0, '127.0.0.1', () => resolve(provider))
    })
    const providerPort = (providerServer.address() as AddressInfo).port

    const db = initDb(dataDir)
    const bookId = 'book-stream-test'
    db.insertBook({
      id: bookId,
      title: 'Stream Test',
      author: 'Test Author',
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
      page_count: 1,
      favorite: 0,
      status: null,
      meta_parsed: 1,
      progress_cfi: null,
      progress_fraction: null,
      created_at: Date.now(),
      updated_at: Date.now(),
    })
    db.setSetting('ai', JSON.stringify({
      provider: 'openai',
      baseUrl: `http://127.0.0.1:${providerPort}/v1`,
      model: 'gpt-4o-mini',
      apiKey: 'test-key',
      promptId: 'context',
      promptCustom: '',
      translatePromptId: 'natural',
      translatePromptCustom: '',
      chatPromptCustom: '',
      summaryPromptCustom: '',
      webSearch: 'off',
      taskModels: {},
    }))
    const chatId = 'chat-stream-test'
    const now = Date.now()
    db.createAiChat({
      id: chatId,
      book_id: bookId,
      title: 'New chat',
      preview: null,
      count: 0,
      created_at: now,
      updated_at: now,
    })

    const app = express()
    app.use(express.json())
    app.use(aiRouter())
    const appServer = await new Promise<http.Server>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server))
    })

    try {
      const appPort = (appServer.address() as AddressInfo).port
      const response = await fetch(`http://127.0.0.1:${appPort}/ai/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: 'What was the harbor like?',
          context: {
            version: 1,
            bookId,
            source: 'reader',
            chapter: 'Chapter 1',
            sectionIndex: 0,
            totalSections: 1,
            progressFraction: 0.1,
          },
        }),
      })
      const body = await response.text()
      const events = body.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { type: string; assistant?: { content: string } })

      expect(response.status).toBe(200)
      expect(events.at(-1)).toMatchObject({
        type: 'done',
        assistant: { content: 'The harbor was quiet.' },
      })
      expect(getDb().listAiChatMessages(chatId).map(message => message.role)).toEqual(['user', 'assistant'])
    } finally {
      await new Promise<void>(resolve => appServer.close(() => resolve()))
      await new Promise<void>(resolve => providerServer.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it('tells the reader when a retry happened instead of hiding it', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-ai-stream-retry-'))
    // first turn fails with a 500 (transient), second succeeds — the stream
    // must include a notice before the answer, because the reader is entitled
    // to know the app had to try twice
    let calls = 0
    const provider = http.createServer(async (req, res) => {
      for await (const _chunk of req) { /* consume */ }
      calls++
      if (calls === 1) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'upstream hiccup' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Second try worked.' }, finish_reason: 'stop' }] }))
    })
    const providerServer = await new Promise<http.Server>(resolve => {
      provider.listen(0, '127.0.0.1', () => resolve(provider))
    })
    const providerPort = (providerServer.address() as AddressInfo).port

    const db = initDb(dataDir)
    const bookId = 'book-retry-test'
    db.insertBook({
      id: bookId, title: 'Retry Test', author: 'Test Author', file: 'files/test.epub',
      file_mime: 'application/epub+zip', cover: null, cover_mime: null, size: 1,
      publisher: null, language: 'en', published_date: null, description: null,
      series: null, series_index: null, page_count: null, favorite: 0, status: null,
      progress_cfi: null, progress_fraction: 0, updated_at: 1, created_at: 1,
    })
    db.setSetting('ai', JSON.stringify({
      provider: 'custom', baseUrl: `http://127.0.0.1:${providerPort}/v1`,
      model: 'mock-model', apiKey: 'secret',
    }))
    const now = Date.now()
    db.createAiChat({ id: 'chat-retry', book_id: bookId, title: 'Retry', preview: null, count: 0, created_at: now, updated_at: now })

    const app = express()
    app.use(express.json())
    app.use(aiRouter())
    const appServer = await new Promise<http.Server>(resolve => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server))
    })

    try {
      const appPort = (appServer.address() as AddressInfo).port
      const response = await fetch(`http://127.0.0.1:${appPort}/ai/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: 'chat-retry',
          text: 'Say something',
          context: { version: 1, bookId, source: 'reader', sectionIndex: 0, totalSections: 1, progressFraction: 0.1 },
        }),
      })
      const events = (await response.text()).trim().split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { type: string; notice?: string; label?: string; assistant?: { content: string } })

      const notice = events.find(e => e.type === 'notice')
      expect(notice).toMatchObject({ type: 'notice', notice: 'retry' })
      expect(notice?.label).toContain('Retrying')
      expect(events.at(-1)).toMatchObject({ type: 'done', assistant: { content: 'Second try worked.' } })
      expect(calls).toBeGreaterThan(1)
    } finally {
      await new Promise<void>(resolve => appServer.close(() => resolve()))
      await new Promise<void>(resolve => providerServer.close(() => resolve()))
      closeDb()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
