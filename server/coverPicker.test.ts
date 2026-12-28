import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp as mkdtempAsync, rm as rmAsync } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { booksRouter } from './books.ts'
import { closeDb, initDb, type BookRow } from './db.ts'

// Reported: the auto cover finder "finds something else sometimes" and there
// is no preview, no undo and no way to see which cover would be applied.
// These tests pin the new contract: candidates + previews first, apply only
// on choice, the original cover snapshotted on the FIRST overwrite, and a
// restore that always brings it back.

afterEach(() => {
  vi.unstubAllGlobals()
  closeDb()
})

const FAKE_JPEG = Buffer.alloc(2048, 7)

const row = (id: string, cover: string | null): BookRow => ({
  id,
  title: 'Moby Dick',
  author: 'Herman Melville',
  file: 'files/x.epub',
  file_mime: 'application/epub+zip',
  cover,
  cover_mime: cover ? 'image/jpeg' : null,
  size: 1,
  publisher: null,
  language: 'en',
  published_date: null,
  description: null,
  series: null,
  series_index: null,
  page_count: null,
  favorite: 0,
  status: 'reading',
  progress_cfi: null,
  progress_fraction: 0,
  updated_at: 1,
  created_at: 1,
})

async function makeApp(bookRow: BookRow) {
  const dataDir = await mkdtempAsync(path.join(os.tmpdir(), 'zreader-cover-'))
  if (bookRow.cover) {
    mkdirSync(path.dirname(path.join(dataDir, bookRow.cover)), { recursive: true })
    writeFileSync(path.join(dataDir, bookRow.cover), FAKE_JPEG)
  }
  initDb(dataDir).insertBook(bookRow)
  const app = express()
  app.use(express.json())
  app.use('/api', booksRouter(dataDir))
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = (server.address() as AddressInfo).port
  const post = (p: string, body?: unknown) => fetch(`http://127.0.0.1:${port}/api${p}`, {
    method: 'POST',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const get = (p: string) => fetch(`http://127.0.0.1:${port}/api${p}`)
  return { dataDir, server, post, get }
}

const stubCoverFetch = () => {
  // the server runs in this process — its own localhost calls (the test's
  // HTTP requests) must pass through to the real fetch, init included
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('http://127.0.0.1')) return realFetch(input as string, init)
    if (url.startsWith('https://openlibrary.org/search.json')) {
      return new Response(JSON.stringify({
        docs: [
          { key: '/works/OL1', title: 'Moby Dick', cover_i: 111 },
          { key: '/works/OL2', title: 'Another', cover_i: 222 },
          { key: '/works/OL3', title: 'No cover here' },
        ],
      }))
    }
    if (url.startsWith('https://covers.openlibrary.org/')) {
      return new Response(FAKE_JPEG)
    }
    throw new Error(`unexpected fetch: ${url}`)
  }))
}

describe('cover picker', () => {
  let cleanup: (() => void) | null = null
  afterEach(() => { cleanup?.(); cleanup = null })

  it('search returns only candidates with covers and whether an original exists', async () => {
    stubCoverFetch()
    const { dataDir, server, post, get } = await makeApp(row('b1', 'covers/b1.jpg'))
    cleanup = () => { server.close(); void rmAsync(dataDir, { recursive: true, force: true }) }
    const res = await get('/books/b1/cover-search')
    const body = await res.json() as { candidates: { coverId: number }[]; hasOriginal: boolean }
    expect(res.status).toBe(200)
    expect(body.candidates.map(c => c.coverId)).toEqual([111, 222])
    expect(body.hasOriginal).toBe(false)
    expect(readdirSync(path.join(dataDir, 'covers'))).toContain('b1.jpg')
  })

  it('apply snapshots the ORIGINAL on the first overwrite and keeps it on later ones', async () => {
    stubCoverFetch()
    const { dataDir, server, post } = await makeApp(row('b1', 'covers/b1.jpg'))
    cleanup = () => { server.close(); void rmAsync(dataDir, { recursive: true, force: true }) }
    const first = await post('/books/b1/cover-refresh', { coverId: 111 })
    expect(first.status).toBe(200)
    const files = readdirSync(path.join(dataDir, 'covers')).sort()
    expect(files).toContain('b1-original.jpg')
    expect(files).toContain('b1-ol.jpg')
    // the snapshot must be the ORIGINAL bytes, not the new cover
    expect(readFileSync(path.join(dataDir, 'covers/b1-original.jpg'))).toEqual(FAKE_JPEG)
    // a second refresh must not overwrite the snapshot with the OL cover
    await post('/books/b1/cover-refresh', { coverId: 222 })
    expect(readFileSync(path.join(dataDir, 'covers/b1-original.jpg'))).toEqual(FAKE_JPEG)
  })

  it('restore brings back the original and removes the OL file', async () => {
    stubCoverFetch()
    const { dataDir, server, post } = await makeApp(row('b1', 'covers/b1.jpg'))
    cleanup = () => { server.close(); void rmAsync(dataDir, { recursive: true, force: true }) }
    await post('/books/b1/cover-refresh', { coverId: 111 })
    expect((await (await post('/books/b1/cover-restore')).json() as { cover_url: string }).cover_url)
      .toBe('/api/books/b1/cover')
    const files = readdirSync(path.join(dataDir, 'covers')).sort()
    expect(files).toContain('b1-original.jpg')
    expect(files).not.toContain('b1-ol.jpg')
    expect(readFileSync(path.join(dataDir, 'covers/b1-original.jpg'))).toEqual(FAKE_JPEG)
  })

  it('restore without an original clears a borrowed cover', async () => {
    stubCoverFetch()
    const { dataDir, server, post } = await makeApp(row('b2', 'covers/b2-ol.jpg'))
    cleanup = () => { server.close(); void rmAsync(dataDir, { recursive: true, force: true }) }
    const res = await post('/books/b2/cover-restore')
    const body = await res.json() as { cover_url: string | null }
    expect(body.cover_url).toBeNull()
    expect(existsSync(path.join(dataDir, 'covers/b2-ol.jpg'))).toBe(false)
  })

  it('preview rejects blank OpenLibrary placeholders with a 404', async () => {
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('http://127.0.0.1')) return realFetch(input as string, init)
      return new Response(Buffer.alloc(43))
    }))
    const { dataDir, server, post } = await makeApp(row('b1', null))
    cleanup = () => { server.close(); void rmAsync(dataDir, { recursive: true, force: true }) }
    const res = await post('/books/b1/cover-refresh', { coverId: 999 })
    expect(res.status).toBe(404)
  })
})
