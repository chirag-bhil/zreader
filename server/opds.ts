import { Router } from 'express'
import multer from 'multer'
import { XMLParser } from 'fast-xml-parser'
import { importBookBuffer, toPublic } from './books.ts'
import { safeFetch } from './ssrf.ts'

/* OPDS catalog support: fetch + parse an OPDS 1.x (Atom XML) or OPDS 2
   (JSON) feed server-side, then download + import books the same way as
   uploads. Keeps outbound fetches server-side (CSP stays tight). */

export interface OpdsEntry {
  id: string
  title: string
  author: string
  url: string
}

const parser = new XMLParser({ ignoreAttributes: false })
const MAX_DOWNLOAD = 500 * 1024 * 1024
const ACQUISITION_RELS = new Set([
  'http://opds-spec.org/acquisition',
  'http://opds-spec.org/acquisition/buy',
  'http://opds-spec.org/acquisition/borrow',
  'http://opds-spec.org/acquisition/subscribe',
  'http://opds-spec.org/acquisition/sample',
  'http://opds-spec.org/acquisition/open-access',
  'acquisition',
  'acquire',
])

const attr = (obj: unknown, name: string): string | undefined => {
  if (obj && typeof obj === 'object') {
    const v = (obj as Record<string, unknown>)[`@_${name}`]
    if (typeof v === 'string') return v
  }
  return undefined
}

const text = (v: unknown): string => {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'object') return String((v as Record<string, unknown>)['#text'] ?? '').trim()
  return ''
}

const toList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v])

function pickAcquisitionLink(links: unknown): { href: string; type: string } | null {
  let fallback: { href: string; type: string } | null = null
  for (const link of toList(links)) {
    const href = attr(link, 'href') ?? text(link)
    if (!href) continue
    const type = attr(link, 'type') ?? ''
    const rel = (attr(link, 'rel') ?? '').toLowerCase()
    if (rel && !rel.startsWith('http://opds-spec.org/acquisition')) continue
    const entry = { href, type }
    if (/epub|zip|octet-stream/.test(type) || !type) return entry
    fallback ??= entry
  }
  return fallback
}

function parseAtomFeed(xml: string): { title: string; entries: OpdsEntry[] } {
  const feed = parser.parse(xml) as Record<string, unknown>
  const root = (feed?.feed ?? {}) as Record<string, unknown>
  const title = text(root.title)
  const entries: OpdsEntry[] = []
  for (const raw of toList(root.entry)) {
    const entry = raw as Record<string, unknown>
    const link = pickAcquisitionLink(entry.link)
    if (!link) continue
    const author = toList(entry.author).map(a => text((a as Record<string, unknown>).name)).filter(Boolean).join(', ')
    entries.push({
      id: attr(entry, 'id') ?? link.href,
      title: text(entry.title) || 'Untitled',
      author,
      url: link.href,
    })
  }
  return { title, entries }
}

function parseOpds2Feed(json: unknown): { title: string; entries: OpdsEntry[] } {
  const root = (json ?? {}) as Record<string, unknown>
  const metadata = (root.metadata ?? {}) as Record<string, unknown>
  const title = text(metadata.title)
  const entries: OpdsEntry[] = []
  for (const raw of toList(root.publications)) {
    const pub = raw as Record<string, unknown>
    const pubMeta = (pub.metadata ?? {}) as Record<string, unknown>
    const link = pickAcquisitionLink(pub.links)
    if (!link) continue
    const authors = toList(pubMeta.author)
      .map(a => text((a as Record<string, unknown>).name))
      .filter(Boolean)
      .join(', ')
    entries.push({
      id: text(pubMeta.identifier) || link.href,
      title: text(pubMeta.title) || 'Untitled',
      author: authors,
      url: link.href,
    })
  }
  return { title, entries }
}

export function parseOpds(body: string, contentType: string): { title: string; entries: OpdsEntry[] } {
  const trimmed = body.trim()
  const isJson = /json/i.test(contentType) || trimmed.startsWith('{')
  if (isJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('Catalog is not valid OPDS JSON')
    }
    return parseOpds2Feed(parsed)
  }
  return parseAtomFeed(trimmed)
}

/** stream a remote file to memory with a hard size cap */
async function downloadCapped(url: string): Promise<Uint8Array> {
  const resp = await safeFetch(url, {
    signal: AbortSignal.timeout(120_000),
    headers: { 'User-Agent': 'zreader/0.5 (+self-hosted ebook reader)' },
  })
  if (!resp.ok) throw new Error(`Download failed: HTTP ${resp.status}`)
  const declared = Number(resp.headers.get('content-length') ?? 0)
  if (declared > MAX_DOWNLOAD) throw new Error('Book is larger than the 500 MB limit')
  const reader = resp.body?.getReader()
  if (!reader) {
    const buf = new Uint8Array(await resp.arrayBuffer())
    if (buf.length > MAX_DOWNLOAD) throw new Error('Book is larger than the 500 MB limit')
    return buf
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.length
      if (total > MAX_DOWNLOAD) throw new Error('Book is larger than the 500 MB limit')
      chunks.push(value)
    }
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

function filenameFromUrl(url: string, contentType: string): string {
  try {
    const u = new URL(url)
    const last = u.pathname.split('/').filter(Boolean).pop() ?? 'book'
    if (last.includes('.') && last.length <= 120) return last
    if (/epub/.test(contentType)) return 'book.epub'
    return 'book'
  } catch {
    return 'book'
  }
}

export function opdsRouter(dataDir: string) {
  const router = Router()

  router.post('/opds/fetch', async (req, res) => {
    const url = String(req.body?.url ?? '').trim()
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Enter a valid http(s) URL' })
    try {
      // safeFetch refuses loopback/private targets and re-validates redirects
      const resp = await safeFetch(url, {
        signal: AbortSignal.timeout(30_000),
        headers: { 'User-Agent': 'zreader/0.5 (+self-hosted ebook reader)' },
      })
      if (!resp.ok) return res.status(502).json({ error: `Catalog fetch failed: HTTP ${resp.status}` })
      const contentType = resp.headers.get('content-type') ?? ''
      const body = await resp.text()
      const parsed = parseOpds(body, contentType)
      if (!parsed.entries.length) return res.status(422).json({ error: 'No downloadable books found in this catalog' })
      res.json(parsed)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Catalog fetch failed'
      res.status(502).json({ error: msg })
    }
  })

  router.post('/opds/import', async (req, res) => {
    const url = String(req.body?.url ?? '').trim()
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Enter a valid http(s) URL' })
    try {
      const buf = await downloadCapped(url)
      const name = filenameFromUrl(url, String(req.body?.contentType ?? ''))
      const result = importBookBuffer(dataDir, buf, name, {
        title: String(req.body?.title ?? ''),
        author: String(req.body?.author ?? ''),
      })
      if (!result.ok) return res.status(422).json({ error: result.error })
      res.status(201).json(toPublic(result.book, [], []))
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Import failed'
      res.status(502).json({ error: msg })
    }
  })

  return router
}
