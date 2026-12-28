import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { getDb } from './db.ts'

/* Metadata enrichment: look the book up on OpenLibrary (search + work
   record), fill empty metadata fields, and add subjects as tags. */

const OL_SEARCH = 'https://openlibrary.org/search.json'
const OL_TIMEOUT_MS = 15_000
const discoverySearchCache = new Map<string, { expires: number; results: MetadataCandidate[] }>()
let nextSearchAt = 0

const LANG_MAP: Record<string, string> = {
  eng: 'en', fre: 'fr', fra: 'fr', spa: 'es', ger: 'de', deu: 'de', ita: 'it',
  por: 'pt', rus: 'ru', chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko', ara: 'ar',
  hin: 'hi', tur: 'tr', dut: 'nl', pol: 'pl', swe: 'sv', dan: 'da', fin: 'fi',
  nor: 'no', heb: 'he', ukr: 'uk', vie: 'vi', tha: 'th', ben: 'bn', tam: 'ta',
}

interface OlWork {
  title?: string
  description?: string | { value: string }
  subjects?: string[]
  publishers?: string[]
  publish_date?: string
  first_publish_date?: string
  languages?: { key: string }[]
  series?: string[]
}

export interface MetadataCandidate {
  key: string
  title: string
  author: string
  year: number | null
  publisher: string
  language: string
  coverId: number | null
  /** reward/ranking signals — omitted from most responses, present on Discover */
  subjects?: string[]
  languages?: string[]
  editionCount?: number
  rating?: number | null
  ratingCount?: number | null
}

interface OlSearchDoc {
  key: string
  title?: string
  author_name?: string[]
  first_publish_year?: number
  publisher?: string[]
  language?: string[]
  cover_i?: number
  subject?: string[]
  edition_count?: number
  ratings_average?: number
  ratings_count?: number
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function pickBest(docs: { key: string; title?: string; author_name?: string[] }[], title: string): { key: string } | null {
  if (!docs.length) return null
  const target = norm(title)
  const exact = docs.find(d => d.title && norm(d.title) === target)
  return (exact ?? docs[0]) ?? null
}

function parseSeries(s: string): { series: string; index: number | null } {
  const m = s.match(/^(.*?)\s*[-–]?\s*(?:book\s*)?(\d+)\s*$/i)
  if (m && m[2]) {
    return { series: m[1]!.trim(), index: Number(m[2]) }
  }
  return { series: s.trim(), index: null }
}

export function toMetadataCandidate(doc: OlSearchDoc): MetadataCandidate {
  const languages = [...new Set((doc.language ?? []).map(code => LANG_MAP[code] ?? code).filter(Boolean))].slice(0, 8)
  return {
    key: doc.key,
    title: doc.title?.trim() || 'Untitled',
    author: doc.author_name?.filter(Boolean).join(', ') ?? '',
    year: Number.isFinite(doc.first_publish_year) ? doc.first_publish_year! : null,
    publisher: doc.publisher?.[0] ?? '',
    language: languages[0] ?? '',
    coverId: Number.isFinite(doc.cover_i) ? doc.cover_i! : null,
    subjects: (doc.subject ?? []).filter(Boolean).slice(0, 40),
    languages,
    editionCount: Number.isFinite(doc.edition_count) ? doc.edition_count : 0,
    rating: Number.isFinite(doc.ratings_average) ? doc.ratings_average! : null,
    ratingCount: Number.isFinite(doc.ratings_count) ? doc.ratings_count! : null,
  }
}

export interface SearchOptions {
  limit?: number
  sort?: 'readinglog' | 'rating' | 'editions' | 'new'
  /** include subject facets in the fields list (recommendation scoring only;
   *  the arrays are large, so catalog browsing keeps them out) */
  includeSubjects?: boolean
  /** minimum gap before the next catalog request; defaults to the polite 1s */
  paceMs?: number
  signal?: AbortSignal
}

export async function searchOpenLibrary(query: string, options: SearchOptions = {}): Promise<MetadataCandidate[]> {
  const limit = Math.min(20, Math.max(1, options.limit ?? 8))
  const cacheKey = `${query.toLocaleLowerCase()}|${limit}|${options.sort ?? ''}|${options.includeSubjects ? 's' : ''}`
  const cached = discoverySearchCache.get(cacheKey)
  if (cached && cached.expires > Date.now()) return cached.results
  const now = Date.now()
  const wait = Math.max(0, nextSearchAt - now)
  nextSearchAt = Math.max(now, nextSearchAt) + (options.paceMs ?? 1000)
  if (wait) await new Promise(resolve => setTimeout(resolve, wait))
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  const fields = ['key', 'title', 'author_name', 'first_publish_year', 'publisher', 'language', 'cover_i', 'edition_count', 'ratings_average', 'ratings_count']
  if (options.includeSubjects) fields.push('subject')
  const params = new URLSearchParams({ q: query, fields: fields.join(','), limit: String(limit) })
  if (options.sort) params.set('sort', options.sort)
  const searchRes = await fetch(
    `${OL_SEARCH}?${params}`,
    { signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(OL_TIMEOUT_MS)]) : AbortSignal.timeout(OL_TIMEOUT_MS) },
  )
  if (!searchRes.ok) throw new Error(`OpenLibrary search failed: HTTP ${searchRes.status}`)
  const search = await searchRes.json() as { docs?: OlSearchDoc[] }
  const results = (search.docs ?? []).filter(doc => /^\/works\/[A-Za-z0-9_-]+$/.test(doc.key)).map(toMetadataCandidate)
  if (discoverySearchCache.size >= 120) discoverySearchCache.delete(discoverySearchCache.keys().next().value!)
  discoverySearchCache.set(cacheKey, { expires: Date.now() + 300_000, results })
  return results
}

async function getWork(key: string): Promise<OlWork> {
  const workRes = await fetch(`https://openlibrary.org${key}.json`, {
    signal: AbortSignal.timeout(OL_TIMEOUT_MS),
  })
  if (!workRes.ok) throw new Error(`OpenLibrary record failed: HTTP ${workRes.status}`)
  return await workRes.json() as OlWork
}

function qualityScore(book: MetadataCandidate): number {
  const popularity = Math.min(6, Math.log1p(book.editionCount ?? 0) / Math.log1p(1000) * 6)
  const rating = book.rating != null && (book.ratingCount ?? 0) >= 5
    ? Math.max(0, Math.min(1, (book.rating - 3.2) / 1.6)) * 4
    : 0
  return popularity + rating + (book.coverId ? 0.5 : 0)
}

function shelfWords(query: string): string {
  return query.replace(/^subject:\s*/i, '').replace(/^["']|["']$/g, '')
    .toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

function shelfSubjectHas(name: string, phrase: string): boolean {
  return shelfWords(name).includes(phrase)
}

function searchTerms(query: string): string[] {
  return shelfWords(query).split(' ')
    .filter(word => word.length > 2 && !['the', 'and', 'for', 'with', 'from', 'into', 'about', 'this', 'that'].includes(word))
}

/* A simple title/author search ("dune", "jenny han") should not return a book
   that merely shares a catalogue keyword with it. Only applied to short,
   non-advanced queries; broad requests keep Open Library's full result set. */
function filterPlainSearch(query: string, books: MetadataCandidate[]): MetadataCandidate[] {
  const terms = searchTerms(query)
  if (!terms.length || terms.length > 2) return books.slice(0, 12)
  const matches = books.filter(book => {
    const haystack = shelfWords(`${book.title} ${book.author}`)
    return terms.every(term => haystack.includes(term))
  })
  return (matches.length ? matches : books).slice(0, 12)
}

function shelfAuthorKey(book: MetadataCandidate): string {
  return (book.author.split(',')[0] ?? book.author).toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function shelfLanguage(): string {
  const row = getDb().db.prepare("SELECT language, COUNT(*) AS n FROM books WHERE language IS NOT NULL AND language <> '' GROUP BY language ORDER BY n DESC LIMIT 1").get() as { language: string } | undefined
  const code = (row?.language ?? 'en').trim().toLowerCase()
  if (code.length === 3) return code
  return Object.entries(LANG_MAP).find(([, short]) => short === code)?.[0] ?? 'eng'
}

/* Subject shelves used to be raw relevance, which mixes in whatever the
   catalog match happens to favour. Blend the most-read works with the
   best-rated ones (filtering the one-rating 5-star noise), keep only works
   actually tagged with the subject, and cap one author at two covers so a
   shelf is not three Harry Potters in a row. */
export async function discoverSearch(query: string): Promise<MetadataCandidate[]> {
  if (!/^subject:/i.test(query)) return filterPlainSearch(query, await searchOpenLibrary(query, { limit: 16 }))
  const phrase = shelfWords(query)
  const localized = `${query} language:${shelfLanguage()}`
  const [popular, rated] = await Promise.allSettled([
    searchOpenLibrary(localized, { limit: 16, sort: 'readinglog', includeSubjects: true }),
    searchOpenLibrary(localized, { limit: 16, sort: 'rating', includeSubjects: true }),
  ])
  const seen = new Set<string>()
  const perAuthor = new Map<string, number>()
  const merged: MetadataCandidate[] = []
  for (const batch of [popular, rated]) {
    if (batch.status !== 'fulfilled') continue
    for (const book of batch.value) {
      if (seen.has(book.key)) continue
      if (batch === rated && (book.ratingCount ?? 0) < 5) continue
      if (phrase && book.subjects?.length && !book.subjects.some(name => shelfSubjectHas(name, phrase))) continue
      const author = shelfAuthorKey(book)
      if ((perAuthor.get(author) ?? 0) >= 2) continue
      seen.add(book.key)
      perAuthor.set(author, (perAuthor.get(author) ?? 0) + 1)
      merged.push(book)
    }
  }
  if (!merged.length) {
    if (popular.status === 'rejected' && rated.status === 'rejected') throw popular.reason
    return []
  }
  return merged.sort((a, b) => qualityScore(b) - qualityScore(a)).slice(0, 12)
}

export function enrichRouter() {
  const router = Router()

  router.get('/discover/preferences', (_req, res) => {
    const row = getDb().db.prepare('SELECT value FROM discover_preferences WHERE key = ?').get('personalize') as { value: string } | undefined
    const ai = getDb().db.prepare('SELECT key, value FROM discover_preferences WHERE key IN (?, ?, ?)').all('aiEnabled', 'aiSearch', 'aiSuggestions') as { key: string; value: string }[]
    const flags = Object.fromEntries(ai.map(item => [item.key, item.value === 'true']))
    res.json({ personalize: row?.value === 'true', aiEnabled: flags.aiEnabled === true, aiSearch: flags.aiSearch === true, aiSuggestions: flags.aiSuggestions === true })
  })

  router.put('/discover/preferences', (req, res) => {
    const keys = ['personalize', 'aiEnabled', 'aiSearch', 'aiSuggestions'] as const
    if (!keys.every(key => typeof req.body?.[key] === 'boolean')) return res.status(400).json({ error: 'Invalid preferences' })
    const statement = getDb().db.prepare('INSERT INTO discover_preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    for (const key of keys) statement.run(key, String(req.body[key]))
    res.json(Object.fromEntries(keys.map(key => [key, req.body[key]])))
  })

  router.get('/discover/feedback', (_req, res) => {
    const rows = getDb().db.prepare('SELECT metadata, preference FROM discover_feedback ORDER BY updated_at DESC').all() as { metadata: string; preference: string }[]
    res.json(rows.flatMap(row => { try { return [{ book: JSON.parse(row.metadata), preference: row.preference }] } catch { return [] } }))
  })

  router.put('/discover/feedback', (req, res) => {
    const { book, preference } = req.body ?? {}
    if (!book || typeof book.key !== 'string' || !/^\/works\/[A-Za-z0-9_-]+$/.test(book.key) || typeof book.title !== 'string' || book.title.length > 500 || typeof book.author !== 'string' || book.author.length > 500 || !['like', 'hide', 'clear'].includes(preference)) return res.status(400).json({ error: 'Invalid feedback' })
    if (preference === 'clear') getDb().db.prepare('DELETE FROM discover_feedback WHERE key = ?').run(book.key)
    else {
      const subjects = Array.isArray(book.subjects)
        ? book.subjects.filter((name: unknown): name is string => typeof name === 'string' && name.length > 0 && name.length <= 80).slice(0, 20)
        : []
      const year = Number.isInteger(book.year) ? book.year : null
      const metadata = { key: book.key, title: book.title, author: book.author, year, ...(subjects.length ? { subjects } : {}) }
      getDb().db.prepare('INSERT INTO discover_feedback (key, metadata, preference, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET metadata = excluded.metadata, preference = excluded.preference, updated_at = excluded.updated_at').run(book.key, JSON.stringify(metadata), preference, Date.now())
    }
    res.status(204).end()
  })

  router.get('/discover/work/:id', async (req, res) => {
    if (!/^[A-Za-z0-9_-]+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid book' })
    try {
      const work = await getWork(`/works/${req.params.id}`)
      const description = typeof work.description === 'string' ? work.description : work.description?.value
      res.json({ description: description ?? '', subjects: (work.subjects ?? []).slice(0, 12) })
    } catch { res.status(502).json({ error: 'Could not load book details' }) }
  })

  router.get('/discover/cover/:id', async (req, res) => {
    if (!/^\d{1,12}$/.test(req.params.id)) return res.status(400).end()
    try {
      const image = await fetch(`https://covers.openlibrary.org/b/id/${req.params.id}-M.jpg?default=false`, { signal: AbortSignal.timeout(OL_TIMEOUT_MS) })
      if (!image.ok || !image.headers.get('content-type')?.startsWith('image/')) return res.status(404).end()
      res.setHeader('Content-Type', image.headers.get('content-type')!)
      res.setHeader('Cache-Control', 'public, max-age=86400')
      res.send(Buffer.from(await image.arrayBuffer()))
    } catch { res.status(502).end() }
  })

  router.get('/discover/wishlist', (_req, res) => {
    const rows = getDb().db.prepare('SELECT metadata FROM discover_wishlist ORDER BY created_at DESC').all() as { metadata: string }[]
    res.json(rows.flatMap(row => { try { return [JSON.parse(row.metadata)] } catch { return [] } }))
  })

  router.put('/discover/wishlist', (req, res) => {
    const b = req.body
    if (!b || typeof b.key !== 'string' || !/^\/works\/[A-Za-z0-9_-]+$/.test(b.key) || typeof b.title !== 'string' || !b.title.trim() || b.title.length > 500) return res.status(400).json({ error: 'Invalid book' })
    const book = { key: b.key, title: b.title, author: typeof b.author === 'string' ? b.author.slice(0, 500) : '', year: Number.isInteger(b.year) ? b.year : null, publisher: typeof b.publisher === 'string' ? b.publisher.slice(0, 500) : '', language: typeof b.language === 'string' ? b.language.slice(0, 30) : '', coverId: Number.isSafeInteger(b.coverId) && b.coverId > 0 ? b.coverId : null }
    getDb().db.prepare('INSERT INTO discover_wishlist (key, metadata, created_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET metadata = excluded.metadata').run(book.key, JSON.stringify(book), Date.now())
    res.json(book)
  })

  router.delete('/discover/wishlist/:id', (req, res) => {
    if (!/^[A-Za-z0-9_-]+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid book' })
    getDb().db.prepare('DELETE FROM discover_wishlist WHERE key = ?').run(`/works/${req.params.id}`)
    res.status(204).end()
  })

  router.get('/discover/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    if (!query || query.length > 200) return res.status(400).json({ error: 'Enter a search of at most 200 characters' })
    try {
      res.json(await discoverSearch(query))
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Catalog search failed' })
    }
  })

  router.get('/books/:id/enrich/search', async (req, res) => {
    const book = getDb().getBook(req.params.id)
    if (!book) return res.status(404).json({ error: 'not found' })
    const requested = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    const query = requested || `${book.title} ${book.author}`.trim()
    if (!query) return res.status(400).json({ error: 'search query required' })
    try {
      res.json(await searchOpenLibrary(query))
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Metadata search failed'
      res.status(502).json({ error: msg })
    }
  })

  router.post('/books/:id/enrich/apply', async (req, res) => {
    const book = getDb().getBook(req.params.id)
    if (!book) return res.status(404).json({ error: 'not found' })
    const candidate = req.body?.candidate as Partial<MetadataCandidate> | undefined
    if (!candidate || typeof candidate.key !== 'string'
      || !/^\/works\/[A-Za-z0-9_-]+$/.test(candidate.key)) {
      return res.status(400).json({ error: 'valid metadata candidate required' })
    }
    try {
      const work = await getWork(candidate.key)
      const desc = typeof work.description === 'string'
        ? work.description
        : work.description?.value ?? null
      const seriesInfo = work.series?.[0] ? parseSeries(work.series[0]) : null
      const langKey = work.languages?.[0]?.key?.replace('/languages/', '') ?? ''
      const language = LANG_MAP[langKey] ?? (typeof candidate.language === 'string' ? candidate.language : null)
      const title = typeof candidate.title === 'string' && candidate.title.trim()
        ? candidate.title.trim() : work.title ?? book.title
      const author = typeof candidate.author === 'string' && candidate.author.trim()
        ? candidate.author.trim() : book.author
      getDb().updateBookMeta(book.id, {
        title,
        author,
        description: desc ? desc.replace(/\s+/g, ' ').slice(0, 5000) : book.description,
        publisher: work.publishers?.[0] ?? (typeof candidate.publisher === 'string' ? candidate.publisher : book.publisher),
        published_date: work.first_publish_date ?? (candidate.year != null ? String(candidate.year) : book.published_date),
        series: seriesInfo?.series ?? book.series,
        series_index: seriesInfo?.index ?? book.series_index,
        language,
      })
      res.json(getDb().getBook(book.id) ?? null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Metadata apply failed'
      res.status(502).json({ error: msg })
    }
  })

  router.post('/books/:id/enrich', async (req, res) => {
    const book = getDb().getBook(req.params.id)
    if (!book) return res.status(404).json({ error: 'not found' })

    try {
      const query = encodeURIComponent(`${book.title} ${book.author}`.trim())
      const searchRes = await fetch(
        `${OL_SEARCH}?q=${query}&fields=key,title,author_name,first_publish_year,publisher,subject,language&limit=5`,
        { signal: AbortSignal.timeout(OL_TIMEOUT_MS) },
      )
      if (!searchRes.ok) return res.status(502).json({ error: `OpenLibrary search failed: HTTP ${searchRes.status}` })
      const search = await searchRes.json() as { docs?: OlSearchDoc[] }
      const best = pickBest(search.docs ?? [], book.title)
      if (!best) return res.status(404).json({ error: 'No match found on OpenLibrary' })

      const work = await getWork(best.key)

      const desc = typeof work.description === 'string'
        ? work.description
        : work.description?.value ?? null
      const seriesInfo = work.series?.[0] ? parseSeries(work.series[0]) : null
      const langKey = work.languages?.[0]?.key?.replace('/languages/', '') ?? ''
      const language = LANG_MAP[langKey] ?? null

      getDb().updateBookMeta(book.id, {
        description: book.description ?? (desc ? desc.replace(/\s+/g, ' ').slice(0, 5000) : undefined),
        publisher: book.publisher ?? work.publishers?.[0] ?? null,
        published_date: book.published_date ?? work.publish_date ?? null,
        series: book.series ?? seriesInfo?.series ?? null,
        series_index: book.series_index ?? seriesInfo?.index ?? null,
        language: book.language ?? language,
      })

      // add subjects as tags (union, capped); two books enriched concurrently
      // can both try to create the same tag — tolerate the UNIQUE conflict
      const existingTags = new Set(getDb().listTags().map(t => t.name.toLowerCase()))
      const wanted = (work.subjects ?? [])
        .map(s => s.trim())
        .filter(s => s.length >= 2 && s.length <= 40)
        .filter(s => !existingTags.has(s.toLowerCase()))
        .slice(0, 6)
      for (const name of wanted) {
        const findTag = () => getDb().listTags().find(t => t.name.toLowerCase() === name.toLowerCase())
        let tag = findTag()
        if (!tag) {
          const tagId = randomUUID()
          try {
            getDb().insertTag({ id: tagId, name, created_at: Date.now() })
          } catch {
            // the other enrichment won the race — its tag is found below
          }
          tag = findTag()
        }
        if (tag) getDb().addTagBook(tag.id, book.id)
      }

      res.json(getDb().getBook(book.id) ?? null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Enrichment failed'
      res.status(502).json({ error: msg })
    }
  })

  return router
}
