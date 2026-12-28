import { Router } from 'express'
import { XMLParser } from 'fast-xml-parser'
import { importBookBuffer, toPublic } from './books.ts'
import { safeFetch } from './ssrf.ts'

/* WebDAV/cloud folder import: list a directory via PROPFIND, then pull
   EPUB/TXT files through the same import pipeline as OPDS downloads. */

const MAX_DOWNLOAD = 500 * 1024 * 1024
const BOOK_EXTS = new Set(['.epub', '.txt', '.fb2', '.mobi', '.azw3'])

const parser = new XMLParser({ ignoreAttributes: false })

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
  // fast-xml-parser coerces numeric text to numbers by default
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (typeof v === 'object') return String((v as Record<string, unknown>)['#text'] ?? '').trim()
  return ''
}

function authHeaders(username?: string, password?: string): Record<string, string> {
  if (!username) return {}
  const token = Buffer.from(`${username}:${password ?? ''}`).toString('base64')
  return { Authorization: `Basic ${token}` }
}

export interface WebdavFile {
  href: string
  name: string
  size: number
}

export function listWebdav(url: string, username?: string, password?: string): Promise<WebdavFile[]> {
  const body = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:displayname/></d:prop></d:propfind>'
  return safeFetch(url, {
    method: 'PROPFIND',
    headers: {
      ...authHeaders(username, password),
      'Content-Type': 'application/xml',
      Depth: '1',
    },
    body,
    signal: AbortSignal.timeout(30_000),
  }).then(async resp => {
    if (!resp.ok) throw new Error(`WebDAV list failed: HTTP ${resp.status}`)
    const xml = await resp.text()
    const root = parser.parse(xml) as Record<string, unknown>
    const multistatus = (root['d:multistatus'] ?? root.multistatus ?? {}) as Record<string, unknown>
    const responses = multistatus['d:response'] ?? multistatus.response
    const list = Array.isArray(responses) ? responses : responses == null ? [] : [responses]
    const files: WebdavFile[] = []
    for (const raw of list) {
      const item = raw as Record<string, unknown>
      const href = decodeURIComponent(text(item['d:href'] ?? item.href))
      if (!href || href.endsWith('/')) continue
      const lower = href.toLowerCase()
      if (![...BOOK_EXTS].some(ext => lower.endsWith(ext))) continue
      const propstats = (item['d:propstat'] ?? item.propstat) as unknown
      const propstat = (Array.isArray(propstats) ? propstats[0] : propstats ?? {}) as Record<string, unknown>
      const prop = (propstat['d:prop'] ?? propstat.prop ?? {}) as Record<string, unknown>
      const display = text(prop['d:displayname'] ?? prop.displayname)
      const size = Number(text(prop['d:getcontentlength'] ?? prop.getcontentlength)) || 0
      files.push({
        href,
        name: display || href.split('/').filter(Boolean).pop() || href,
        size,
      })
    }
    return files
  })
}

/** stream a remote file to memory with a hard size cap (basic auth supported) */
async function downloadCapped(url: string, username?: string, password?: string): Promise<Uint8Array> {
  const resp = await safeFetch(url, {
    headers: { ...authHeaders(username, password), 'User-Agent': 'zreader/0.5 (+self-hosted ebook reader)' },
    signal: AbortSignal.timeout(120_000),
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

export function webdavRouter(dataDir: string) {
  const router = Router()

  router.post('/webdav/list', async (req, res) => {
    const url = String(req.body?.url ?? '').trim()
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Enter a valid http(s) URL' })
    const username = String(req.body?.username ?? '').trim() || undefined
    const password = String(req.body?.password ?? '') || undefined
    try {
      const files = await listWebdav(url, username, password)
      if (!files.length) return res.status(422).json({ error: 'No EPUB/TXT books found in this folder' })
      res.json({ files })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebDAV list failed'
      res.status(502).json({ error: msg })
    }
  })

  router.post('/webdav/import', async (req, res) => {
    const url = String(req.body?.url ?? '').trim()
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Enter a valid http(s) URL' })
    const username = String(req.body?.username ?? '').trim() || undefined
    const password = String(req.body?.password ?? '') || undefined
    try {
      const buf = await downloadCapped(url, username, password)
      const name = decodeURIComponent(url.split('/').filter(Boolean).pop() ?? 'book')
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
