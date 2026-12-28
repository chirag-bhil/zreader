import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { booksRouter } from './books.ts'
import { closeDb, initDb, type BookRow } from './db.ts'

afterEach(() => closeDb())

const row = (id: string): BookRow => ({
  id,
  title: 'Partial Patch',
  author: 'A',
  file: 'files/x.epub',
  file_mime: 'application/epub+zip',
  cover: null,
  cover_mime: null,
  size: 1,
  publisher: null,
  language: 'en',
  published_date: null,
  description: null,
  series: 'Saga',
  series_index: 3,
  page_count: null,
  favorite: 0,
  status: 'reading',
  progress_cfi: null,
  progress_fraction: 0,
  updated_at: 1,
  created_at: 1,
})

describe('PATCH /books/:id', () => {
  it('keeps the fields a partial patch never mentioned', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zreader-books-patch-'))
    initDb(dataDir).insertBook(row('b1'))

    const app = express()
    app.use(express.json())
    app.use('/api', booksRouter(dataDir))
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const port = (server.address() as AddressInfo).port
    const patch = async (body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/books/b1`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return res.json() as Promise<Record<string, unknown>>
    }

    // exactly what the library's favourite toggle sends — a bookmark/status/
    // series wipe here is silent data loss the reader cannot even see
    const toggled = await patch({ favorite: true })
    expect(toggled.favorite).toBe(true)
    expect(toggled.status).toBe('reading')
    expect(toggled.series).toBe('Saga')
    expect(toggled.series_index).toBe(3)

    // an explicit null still clears, so the metadata dialog can reset a field
    const cleared = await patch({ status: null, series_index: null })
    expect(cleared.status).toBeNull()
    expect(cleared.series_index).toBeNull()
    expect(cleared.favorite).toBe(true)
    expect(cleared.series).toBe('Saga')

    // an empty string clears too (how the dialog sends a blanked input)
    const blanked = await patch({ series: '' })
    expect(blanked.series).toBeNull()
    expect(blanked.favorite).toBe(true)

    server.close()
    await rm(dataDir, { recursive: true, force: true })
  })
})
