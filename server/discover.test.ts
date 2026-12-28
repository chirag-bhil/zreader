import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { expect, it, vi } from 'vitest'
import { initDb, closeDb } from './db.ts'
import { enrichRouter } from './enrich.ts'
import { aiRouter } from './ai.ts'
import { buildTasteProfile, discoverRouter, titleKey, workKey } from './discover.ts'

it('keeps Discover data separate and blocks AI until both switches are enabled', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'zreader-discover-'))
  initDb(dir)
  const app = express(); app.use(express.json()); app.use('/api', enrichRouter()); app.use('/api', aiRouter())
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const put = (body: unknown) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    const book = { key: '/works/OL1W', title: 'Example', author: 'Someone', year: 2000, publisher: '', language: '', coverId: null }
    expect((await fetch(`${base}/discover/wishlist`, put(book))).status).toBe(200)
    expect(await (await fetch(`${base}/discover/wishlist`)).json()).toMatchObject([book])
    expect((await fetch(`${base}/discover/feedback`, put({ book, preference: 'hide' }))).status).toBe(204)
    expect(await (await fetch(`${base}/discover/feedback`)).json()).toMatchObject([{ book: { key: book.key }, preference: 'hide' }])
    const prefs = { personalize: true, aiEnabled: false, aiSearch: true, aiSuggestions: true }
    expect((await fetch(`${base}/discover/preferences`, put(prefs))).status).toBe(200)
    expect(await (await fetch(`${base}/discover/preferences`)).json()).toEqual(prefs)
    const blocked = await fetch(`${base}/discover/find`, { ...put({ request: 'a mystery' }), method: 'POST' })
    expect(blocked.status).toBe(403)
    expect((await fetch(`${base}/discover/wishlist/OL1W`, { method: 'DELETE' })).status).toBe(204)
    expect(await (await fetch(`${base}/discover/wishlist`)).json()).toEqual([])
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb()
    await rm(dir, { recursive: true, force: true })
  }
})

it('adds Discover tables to an existing database without changing existing books', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'zreader-discover-migration-'))
  try {
    const db = initDb(dir)
    db.db.prepare("INSERT INTO books (id, title, author, file, file_mime, size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run('old', 'Existing book', 'Author', 'old.epub', 'application/epub+zip', 1, 1, 1)
    db.db.exec('DROP TABLE discover_feedback; DROP TABLE discover_wishlist; DROP TABLE discover_preferences;')
    closeDb()
    const upgraded = initDb(dir)
    expect(upgraded.getBook('old')?.title).toBe('Existing book')
    expect(upgraded.db.prepare('SELECT count(*) AS n FROM discover_wishlist').get()).toMatchObject({ n: 0 })
  } finally { closeDb(); await rm(dir, { recursive: true, force: true }) }
})

it('uses the configured mock AI to search the mock catalog only after opt-in', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'zreader-discover-ai-'))
  initDb(dir)
  const app = express(); app.use(express.json()); app.use('/api', enrichRouter()); app.use('/api', aiRouter())
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const realFetch = globalThis.fetch
  let calls = 0
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('mock-provider.test')) { calls++; return Response.json({ choices: [{ message: { content: 'quiet mystery' } }] }) }
    if (url.startsWith('https://openlibrary.org/search.json')) return Response.json({ docs: [{ key: '/works/OL42W', title: 'A Mystery', author_name: ['A Writer'] }] })
    return realFetch(input, init)
  }))
  const put = (body: unknown) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    await fetch(`${base}/ai/config`, put({ provider: 'custom', baseUrl: 'https://mock-provider.test/v1', model: 'mock', apiKey: 'test-only' }))
    await fetch(`${base}/discover/preferences`, put({ personalize: false, aiEnabled: true, aiSearch: true, aiSuggestions: false }))
    const response = await fetch(`${base}/discover/find`, { ...put({ request: 'a quiet mystery' }), method: 'POST' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ query: 'quiet mystery', books: [{ key: '/works/OL42W' }] })
    expect(calls).toBe(1)
  } finally {
    vi.unstubAllGlobals()
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb(); await rm(dir, { recursive: true, force: true })
  }
})

it('normalises works, not edition records', () => {
  expect(titleKey('The Summer I Turned Pretty Trilogy')).toBe(titleKey('The Summer I Turned Pretty'))
  expect(titleKey('Frankenstein; or, The Modern Prometheus')).toBe('frankenstein')
  expect(titleKey('The Hobbit or There and Back Again')).toBe('hobbit')
  expect(titleKey('Dune, Dune Messiah, Children of Dune')).toBe('dune')
  expect(workKey('The Summer I Turned Pretty Trilogy', 'Jenny Han'))
    .toBe(workKey('The Summer I Turned Pretty', 'Jenny Han'))
})

it('builds a taste profile from reading, wishlist and feedback', () => {
  const now = Date.now()
  const profile = buildTasteProfile({
    books: [
      { id: 'alpha', title: 'The Summer I Turned Pretty Trilogy', author: 'Jenny Han', favorite: 1, status: null, progress_fraction: 0, updated_at: now, created_at: now, language: 'en', published_date: '2009', subjects: ['Young adult fiction', 'Romance'] },
      { id: 'beta', title: 'Mistborn', author: 'Brandon Sanderson', favorite: 0, status: 'reading', progress_fraction: 0.4, updated_at: now, created_at: now, language: 'en', published_date: '2006', subjects: ['Fantasy', 'Epic fantasy'] },
    ] as never,
    wishlist: [{ key: '/works/SAVEDX', title: 'Saved One', author: 'Jenny Han' }],
    feedback: [{ book: { key: '/works/HIDDENX', title: 'Hidden One', author: 'Alex Michaelides', subjects: ['Thriller'] }, preference: 'hide' }],
    readingSeconds: { beta: 3600 },
    annotationCounts: { alpha: 3 },
  })
  expect(profile.authors.map(author => author.name)).toContain('Jenny Han')
  expect(profile.subjects.map(subject => subject.key)).toEqual(expect.arrayContaining(['romance', 'fantasy']))
  expect(profile.hiddenSubjects.has('thriller')).toBe(true)
  expect(profile.coldStart).toBe(false)
  expect(profile.summary).toMatchObject({ read: 2, saved: 1, liked: 0, hidden: 1 })
  expect(profile.excludedWorks).toContain(workKey('The Summer I Turned Pretty Trilogy', 'Jenny Han'))
  expect(profile.excludedWorks).toContain(workKey('Saved One', 'Jenny Han'))
  expect(profile.excludedWorks).toContain(workKey('Hidden One', 'Alex Michaelides'))
})

it('recommends scored, diverse, on-author works and excludes owned, saved and hidden ones', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'zreader-discover-engine-'))
  const db = initDb(dir)
  const now = Date.now()
  const insertBook = db.db.prepare('INSERT INTO books (id, title, author, file, file_mime, size, created_at, updated_at, favorite, language, published_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  insertBook.run('owned-1', 'Owned Book Trilogy', 'Test Author Alpha', 'a.epub', 'application/epub+zip', 1, now, now, 1, 'en', '2020')
  db.db.prepare('INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)').run('tag-fantasy', 'Fantasy', now)
  db.db.prepare('INSERT INTO book_tags (tag_id, book_id, added_at) VALUES (?, ?, ?)').run('tag-fantasy', 'owned-1', now)
  db.db.prepare('INSERT INTO discover_wishlist (key, metadata, created_at) VALUES (?, ?, ?)').run('/works/OLSAVEDW', JSON.stringify({ key: '/works/OLSAVEDW', title: 'Saved Work', author: 'Saved Author' }), now)
  db.db.prepare('INSERT INTO discover_feedback (key, metadata, preference, updated_at) VALUES (?, ?, ?, ?)').run('/works/OLHIDDENW', JSON.stringify({ key: '/works/OLHIDDENW', title: 'Hidden Work', author: 'Hidden Writer', subjects: ['Fantasy'] }), 'hide', now)

  const app = express(); app.use(express.json()); app.use('/api', enrichRouter()); app.use('/api', discoverRouter())
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const realFetch = globalThis.fetch
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.hostname !== 'openlibrary.org') return realFetch(input, init)
    const query = url.searchParams.get('q') ?? ''
    calls.push(query)
    const doc = (key: string, title: string, author: string, extra: Record<string, unknown> = {}) => ({ key, title, author_name: [author], first_publish_year: 2021, edition_count: 40, ratings_average: 4.3, ratings_count: 90, cover_i: 12, ...extra })
    if (query.includes('Test Author Alpha')) return Response.json({ docs: [
      doc('/works/OLDUPW', 'Owned Book', 'Test Author Alpha'),
      doc('/works/OLFRESHW', 'Fresh Alpha Book', 'Test Author Alpha', { subject: ['Fantasy', 'Epic fantasy'] }),
      doc('/works/OLBIOW', 'Test Author Alpha: A Life', 'Some Critic'),
      doc('/works/OLHIDDENW', 'Hidden Work', 'Hidden Writer', { subject: ['Fantasy'] }),
    ] })
    if (query.includes('Saved Author')) return Response.json({ docs: [
      doc('/works/OLSAVEDW', 'Saved Work', 'Saved Author'),
      doc('/works/OLSAVED2W', 'Another Saved Author Book', 'Saved Author'),
    ] })
    if (query.includes('subject:"Fantasy"')) return Response.json({ docs: [
      doc('/works/OLFANTW', 'Fresh Fantasy', 'Fantasy Writer', { subject: ['Fantasy', 'Epic fantasy'] }),
      doc('/works/OLHIDDENW', 'Hidden Work', 'Hidden Writer', { subject: ['Fantasy'] }),
    ] })
    return Response.json({ docs: [] })
  }))
  const put = (body: unknown) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    await fetch(`${base}/discover/preferences`, put({ personalize: true, aiEnabled: false, aiSearch: false, aiSuggestions: false }))
    const response = await fetch(`${base}/discover/recommendations`)
    expect(response.status).toBe(200)
    const data = await response.json() as { books: { title: string; reason: string }[]; profile: { summary: object }; notices: string[] }
    const titles = data.books.map(book => book.title)
    expect(titles).not.toContain('Owned Book')
    expect(titles).not.toContain('Saved Work')
    expect(titles).not.toContain('Hidden Work')
    expect(titles).not.toContain('Test Author Alpha: A Life')
    expect(titles).toContain('Fresh Alpha Book')
    expect(titles).toContain('Fresh Fantasy')
    expect(data.books.every(book => typeof book.reason === 'string' && book.reason.length > 0)).toBe(true)
    expect(data.profile.summary).toMatchObject({ read: 1, saved: 1, hidden: 1 })
    expect(calls.length).toBeLessThanOrEqual(6)
  } finally {
    vi.unstubAllGlobals()
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb(); await rm(dir, { recursive: true, force: true })
  }
})

it('turns an AI JSON answer into several catalogue searches and removes owned books', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'zreader-discover-ai-search-'))
  const db = initDb(dir)
  const now = Date.now()
  db.db.prepare('INSERT INTO books (id, title, author, file, file_mime, size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('owned-2', 'Owned Quest', 'Test Author Beta', 'b.epub', 'application/epub+zip', 1, now, now)
  const app = express(); app.use(express.json()); app.use('/api', enrichRouter()); app.use('/api', aiRouter())
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const realFetch = globalThis.fetch
  let providerCalls = 0
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('mock-provider.test')) {
      providerCalls++
      return Response.json({ choices: [{ message: { content: '{"queries":["quiet test mystery","tiny test town"]}' } }] })
    }
    if (url.startsWith('https://openlibrary.org/search.json')) {
      const query = new URL(url).searchParams.get('q') ?? ''
      if (query.includes('quiet test mystery')) return Response.json({ docs: [
        { key: '/works/OLGOOD1W', title: 'The Quiet Test Mystery', author_name: ['Test Mystery Writer'], subject: ['Cozy mystery'], edition_count: 30, ratings_average: 4.4, ratings_count: 40 },
        { key: '/works/OLOWNED2W', title: 'Owned Quest', author_name: ['Test Author Beta'] },
      ] })
      if (query.includes('tiny test town')) return Response.json({ docs: [
        { key: '/works/OLGOOD2W', title: 'The Tiny Test Town', author_name: ['Test Town Writer'], subject: ['Small town'], edition_count: 12, ratings_average: 4.1, ratings_count: 20 },
      ] })
      return Response.json({ docs: [] })
    }
    return realFetch(input, init)
  }))
  const put = (body: unknown) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  try {
    await fetch(`${base}/ai/config`, put({ provider: 'custom', baseUrl: 'https://mock-provider.test/v1', model: 'mock', apiKey: 'test-only' }))
    await fetch(`${base}/discover/preferences`, put({ personalize: false, aiEnabled: true, aiSearch: true, aiSuggestions: false }))
    const response = await fetch(`${base}/discover/find`, { ...put({ request: 'a quiet mystery in a tiny town' }), method: 'POST' })
    expect(response.status).toBe(200)
    const data = await response.json() as { queries: string[]; books: { title: string }[]; notice: string }
    expect(data.queries).toEqual(['quiet test mystery', 'tiny test town'])
    expect(data.books.map(book => book.title)).toContain('The Quiet Test Mystery')
    expect(data.books.map(book => book.title)).toContain('The Tiny Test Town')
    expect(data.books.map(book => book.title)).not.toContain('Owned Quest')
    expect(data.notice).toContain('quiet test mystery')
    expect(providerCalls).toBe(1)
  } finally {
    vi.unstubAllGlobals()
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb(); await rm(dir, { recursive: true, force: true })
  }
})
