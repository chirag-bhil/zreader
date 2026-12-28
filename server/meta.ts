import path from 'node:path'
import { unzipLimited } from './unzip.ts'
import { XMLParser } from 'fast-xml-parser'

export interface EpubMeta {
  title: string | null
  author: string | null
  publisher: string | null
  language: string | null
  published_date: string | null
  description: string | null
  series: string | null
  series_index: number | null
  page_count: number | null
  cover: { data: Uint8Array; mime: string } | null
}

type Xml = Record<string, unknown>

const parser = new XMLParser({ ignoreAttributes: false })

const attr = (obj: unknown, name: string): string | undefined => {
  if (obj && typeof obj === 'object') {
    const v = (obj as Xml)[`@_${name}`]
    if (typeof v === 'string') return v
  }
  return undefined
}

const firstText = (v: unknown): string | null => {
  if (v == null) return null
  if (typeof v === 'string') return v.trim() || null
  if (Array.isArray(v)) {
    for (const item of v) {
      const t = firstText(item)
      if (t) return t
    }
    return null
  }
  if (typeof v === 'object') {
    const t = (v as Xml)['#text']
    if (typeof t === 'string') return t.trim() || null
  }
  return null
}

const toList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v])

const resolveHref = (opfDir: string, href: string): string =>
  path.posix.normalize(path.posix.join(opfDir, href.split('#')[0] ?? ''))

const mimeFromExt = (name: string): string => {
  const ext = path.extname(name).toLowerCase()
  switch (ext) {
    case '.png': return 'image/png'
    case '.gif': return 'image/gif'
    case '.webp': return 'image/webp'
    case '.svg': return 'image/svg+xml'
    default: return 'image/jpeg'
  }
}

const isNavDoc = (item: unknown): boolean =>
  (attr(item, 'properties') ?? '').split(/\s+/).includes('nav')

export function parseEpubMeta(buf: Uint8Array): EpubMeta | null {
  let files: Record<string, Uint8Array>
  try {
    // budget: a real EPUB stays well under 1 GiB expanded; a crafted
    // zip-bomb EPUB must not OOM the metadata parser
    files = unzipLimited(buf, 1024 * 1024 * 1024, 20000)
  } catch (err) {
    console.warn('Failed to unzip epub for metadata', err instanceof Error ? err.message : err)
    return null
  }
  const get = (name: string): Uint8Array | undefined => {
    const norm = name.replace(/^\/+/, '')
    return files[norm] ?? files[norm.replace(/^META-INF\//, 'META-INF/')]
  }

  const containerText = files['META-INF/container.xml']
  if (!containerText) return null
  const container = parser.parse(new TextDecoder().decode(containerText)) as unknown as Xml
  const containerEl = (container?.container ?? {}) as Xml
  const rootfiles = (containerEl.rootfiles ?? {}) as Xml
  const rootfile = rootfiles.rootfile as unknown
  const rootfilePath = attr(rootfile, 'full-path') ?? firstText(
    Array.isArray(rootfile) ? rootfile[0] : rootfile) ?? ''
  if (!rootfilePath) return null

  const opfText = files[rootfilePath]
  if (!opfText) return null
  const opf = parser.parse(new TextDecoder().decode(opfText)) as unknown as Xml
  const pkg = opf?.package as Xml | undefined
  if (!pkg) return null

  const metadata = (pkg.metadata ?? {}) as Xml
  const manifest = toList((pkg.manifest as Xml | undefined)?.item ?? [])
  // XML text fields may carry entities (&amp;, &#39;, …) that fast-xml-parser
  // leaves as-is — decode them so titles/authors don't end up with literal
  // "&#39;" in the library
  const XML_ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  }
  const decodeEntities = (s: string): string =>
    s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, ent: string) => {
      if (ent[0] === '#') {
        const code = ent[1] === 'x' || ent[1] === 'X'
          ? parseInt(ent.slice(2), 16)
          : parseInt(ent.slice(1), 10)
        return Number.isFinite(code) && code > 0 && code < 0x10ffff
          ? String.fromCodePoint(code)
          : m
      }
      return XML_ENTITIES[ent] ?? m
    })
  const rawTitle = firstText(metadata['dc:title']) ?? firstText(metadata.title)
  const title = rawTitle ? decodeEntities(rawTitle.replace(/\s+/g, ' ').trim()) : null
  const language = firstText(metadata['dc:language']) ?? firstText(metadata.language)
  const publisher = firstText(metadata['dc:publisher']) ?? firstText(metadata.publisher)
  const publishedDate = firstText(metadata['dc:date']) ?? firstText(metadata.date)
  const rawDescription = firstText(metadata['dc:description']) ?? firstText(metadata.description)
  const description = rawDescription
    ? rawDescription.replace(/<[^>]*>/g, ' ').replace(/&[a-zA-Z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim()
    : null

  let author: string | null = null
  let authorFallback: string | null = null
  for (const creator of toList(metadata['dc:creator'])) {
    const name = firstText(creator)
    if (!name) continue
    const role = attr(creator, 'role') ?? attr(creator, 'opf:role')
    if (role === 'aut') {
      author = decodeEntities(name.replace(/\s+/g, ' ').trim())
      break
    }
    authorFallback ??= decodeEntities(name.replace(/\s+/g, ' ').trim())
  }
  author ??= authorFallback

  let series: string | null = null
  let seriesIndex: number | null = null
  for (const meta of toList(metadata.meta)) {
    const name = attr(meta, 'name')
    const content = attr(meta, 'content')
    if (!name || content == null) continue
    if (name === 'calibre:series') series = content
    else if (name === 'calibre:series_index') {
      const n = Number(content)
      if (Number.isFinite(n)) seriesIndex = n
    }
  }

  // page count from the page-list nav document
  let pageCount: number | null = null
  const opfDir = path.posix.dirname(rootfilePath)
  const navItem = manifest.find(isNavDoc)
  if (navItem) {
    const navHref = attr(navItem, 'href')
    if (navHref) {
      const navText = files[resolveHref(opfDir, navHref)]
      if (navText) {
        const html = new TextDecoder().decode(navText)
        const m = html.match(/<nav[^>]*epub:type=["'][^"']*page-list["'][\s\S]*?<\/nav>/i)
        const count = (m ? m[0] : html).match(/<li[\s>]/gi)?.length ?? 0
        if (count > 0) pageCount = count
      }
    }
  }
  if (pageCount == null) {
    const ncxItem = manifest.find(i => attr(i, 'media-type') === 'application/x-dtbncx+xml')
    if (ncxItem) {
      const ncxHref = attr(ncxItem, 'href')
      if (ncxHref) {
        const ncxText = files[resolveHref(opfDir, ncxHref)]
        if (ncxText) {
          const ncx = parser.parse(new TextDecoder().decode(ncxText)) as unknown as Xml
          const ncxRoot = (ncx?.ncx ?? {}) as Xml
          const targets = toList((ncxRoot.pageList as Xml | undefined)?.pageTarget ?? [])
          if (targets.length > 0) pageCount = targets.length
        }
      }
    }
  }

  // embedded cover: manifest item with properties="cover-image" or meta name="cover"
  let cover: EpubMeta['cover'] = null
  let coverId: string | null = null
  const coverItem = manifest.find(i =>
    (attr(i, 'properties') ?? '').split(/\s+/).includes('cover-image'))
  coverId = coverItem ? attr(coverItem, 'id') ?? null : null
  if (!coverId) {
    for (const meta of toList(metadata.meta)) {
      if (attr(meta, 'name') === 'cover') {
        coverId = attr(meta, 'content') ?? null
        break
      }
    }
  }
  if (coverId) {
    const item = manifest.find(i => attr(i, 'id') === coverId)
    const href = item ? attr(item, 'href') : undefined
    if (href) {
      const data = files[resolveHref(opfDir, href)]
      if (data && data.length > 0) {
        cover = { data, mime: mimeFromExt(href) }
      }
    }
  }

  return {
    title,
    author,
    publisher,
    language,
    published_date: publishedDate,
    description,
    series,
    series_index: seriesIndex,
    page_count: pageCount,
    cover,
  }
}

/* ---------- MOBI (PalmDOC) metadata ---------- */

export const isMobi = (buf: Uint8Array): boolean => {
  if (buf.length < 68) return false
  // PDB record type/creator at offset 60 — MOBI/AZW files are
  // 'BOOKMOBI'/'TEXtREAd' at 60, or PDB type 'BOOK' + creator 'MOBI'
  const at = (off: number, len: number): string =>
    String.fromCharCode(...buf.subarray(off, off + len))
  const t = at(60, 8)
  if (t === 'BOOKMOBI' || t === 'TEXtREAd') return true
  return at(60, 4) === 'BOOK' && at(64, 4) === 'MOBI'
}

const readExthStrings = (buf: Uint8Array): Record<number, string> => {
  const out: Record<number, string> = {}
  try {
    // PDB: 78-byte header + record-offset table; record 0 data follows.
    // MOBI header: 'BOOKMOBI' + length(4) + type(4) + ... + mobiHeaderLen
    // (2 bytes at 20) + exthFlags (4 bytes at 128). EXTH lives right after
    // the mobi header when exthFlags & 0x40.
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const rec0 = view.getUint32(78, false)
    // MOBI header: magic at +16, length at +20 (4 bytes), exthFlags at +128
    const mobiHeaderLen = view.getUint32(rec0 + 20, false)
    const exthFlags = view.getUint32(rec0 + 128, false)
    if (!(exthFlags & 0x40)) return out
    let p = rec0 + 16 + mobiHeaderLen
    if (String.fromCharCode(...buf.subarray(p, p + 4)) !== 'EXTH') return out
    const count = view.getUint32(p + 8, false)
    p += 12
    for (let i = 0; i < count && p + 8 <= buf.length; i++) {
      const type = view.getUint32(p, false)
      const len = view.getUint32(p + 4, false)
      p += 8
      if (len <= 8 || p + len - 8 > buf.length) break
      const value = new TextDecoder().decode(buf.subarray(p, p + len - 8)).trim()
      if (value && !out[type]) out[type] = value
      p += len - 8
    }
  } catch { /* malformed mobi */ }
  return out
}

/** extract title/author from a MOBI/AZW file (EXTH records 503/100, with
 *  the PDB name as title fallback) */
export function parseMobiMeta(buf: Uint8Array): EpubMeta | null {
  if (!isMobi(buf)) return null
  let title: string | null = null
  let author: string | null = null
  try {
    const exth = readExthStrings(buf)
    title = exth[503] ?? null
    author = exth[100] ?? null
    if (!title) {
      const pdbName = String.fromCharCode(...buf.subarray(0, 32)).replace(/\0.*$/, '').trim()
      if (pdbName) title = pdbName
    }
  } catch { /* malformed mobi */ }
  return {
    title: title || null,
    author: author || null,
    publisher: null,
    language: null,
    published_date: null,
    description: null,
    series: null,
    series_index: null,
    page_count: null,
    cover: null,
  }
}
