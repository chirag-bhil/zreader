import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { unzipLimited } from './unzip.ts'
import { getDb } from './db.ts'
import { importBookBuffer } from './books.ts'
import { parseEpubMeta } from './meta.ts'

/* Readest library import: accepts Readest's backup zip (library.json +
   <hash>/{bookfile,cover.png,config.json} — see the Readest backupService
   format) and its per-book annotations JSON ($format: 'readest-annotations').
   Books, covers, progress, reading status, tags and annotations all land in
   zreader's tables. Hash-dirs in the zip that library.json does not list are
   imported as orphans (Readest's own restore does the same), and a book
   whose library.json hash doesn't match its zip directory is recovered via
   a title-based fallback. Books whose files genuinely aren't in the backup
   are reported with the real reason, never a misleading one. */

export interface ReadestImportReport {
  imported: number
  skipped: { title: string; reason: string; candidates?: string[] }[]
  annotations: number
  bookmarks: number
  tags: number
  progress: number
  /** how many book files the zip actually contains — lets the report say
   *  "the file is simply not in this backup" with certainty */
  zipBookFileCount: number
}

const SUPPORTED_EXTS = new Set(['.epub', '.txt', '.mobi', '.azw', '.azw3'])
const MAX_BOOK_BYTES = 500 * 1024 * 1024

// Readest note styles → zreader kinds (squiggly maps to underline — zreader
// has no squiggly style yet)
const KIND_MAP: Record<string, 'highlight' | 'underline'> = {
  highlight: 'highlight',
  underline: 'underline',
  squiggly: 'underline',
}
// Readest colors → zreader's 6-color palette (hex custom colors → yellow)
const COLOR_MAP: Record<string, string> = {
  red: 'pink',
  yellow: 'yellow',
  green: 'green',
  blue: 'blue',
  violet: 'purple',
}
const STATUS_MAP: Record<string, string | null> = {
  unread: 'unread',
  reading: 'reading',
  finished: 'completed',
  abandoned: 'paused',
}

interface ReadestBook {
  hash?: string
  format?: string
  title?: string
  author?: string
  tags?: string[]
  progress?: [number, number]
  readingStatus?: string
  primaryLanguage?: string
  metadata?: {
    language?: string | string[]
    publisher?: string
    published?: string
    description?: string
    series?: string
    seriesIndex?: number
    pageCount?: number
  }
}

interface ReadestBookNote {
  type?: string
  cfi?: string
  text?: string
  style?: string
  color?: string
  note?: string
  global?: boolean
  deletedAt?: number
  createdAt?: number
  updatedAt?: number
}

interface ReadestConfig {
  progress?: [number, number]
  location?: string
  booknotes?: ReadestBookNote[]
}

function parseJson<T>(buf: Uint8Array | undefined, what: string): T | null {
  if (!buf) return null
  try {
    return JSON.parse(new TextDecoder().decode(buf)) as T
  } catch {
    throw new Error(`${what} is not valid JSON`)
  }
}

function importNoteRow(bookId: string, n: ReadestBookNote, report: ReadestImportReport) {
  if (!n.cfi) return
  // deleted notes stay in Readest's config for sync — never resurrect them
  if (n.deletedAt != null) return
  const now = Date.now()
  const stamp = n.updatedAt ?? n.createdAt ?? now
  if (n.type === 'bookmark') {
    const label = (n.text ?? '').trim().slice(0, 120) || 'Bookmark'
    // bookmarks carry no content to update — an identical row means the
    // export was already imported (re-runs must not pile up bookmarks)
    const dup = getDb().listBookmarks(bookId).find(b => b.cfi === n.cfi && b.label === label)
    if (dup) return
    getDb().insertBookmark({
      id: randomUUID(),
      book_id: bookId,
      cfi: n.cfi,
      label,
      created_at: n.createdAt ?? now,
    })
    report.bookmarks++
  } else if (n.type === 'annotation' || n.type === 'excerpt') {
    const kind = KIND_MAP[n.style ?? 'highlight'] ?? 'highlight'
    const color = COLOR_MAP[n.color ?? ''] ?? 'yellow'
    const excerpt = (n.text ?? '').trim().slice(0, 500) || null
    // idempotency: re-importing the same export (or a re-run of the backup)
    // must not duplicate — an existing row with the same text wins if it is
    // newer or equal
    const dup = getDb().listAnnotations(bookId)
      .find(a => a.cfi === n.cfi && a.kind === kind && (a.excerpt ?? '') === (excerpt ?? ''))
    if (dup && (dup.updated_at ?? 0) >= stamp) return
    getDb().insertAnnotation({
      id: randomUUID(),
      book_id: bookId,
      cfi: n.cfi,
      kind,
      color,
      note: n.note || null,
      excerpt,
      style: n.style === 'squiggly' ? 'squiggly' : null,
      global: n.global === true ? 1 : 0,
      created_at: n.createdAt ?? now,
      updated_at: stamp,
    })
    report.annotations++
  }
}

// lenient name normalization for title-based fallback matching
const norm = (s: string): string =>
  s.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/[^a-z0-9]+/g, ' ').trim()

// token-overlap similarity (significant words only) for candidate listing
const STOPWORDS = new Set([
  'the', 'and', 'not', 'you', 'for', 'are', 'with', 'his', 'her', 'that',
  'this', 'from', 'have', 'has', 'was', 'were', 'will', 'what', 'why',
  'how', 'who', 'when', 'where', 'which', 'into', 'over', 'under', 'about',
  'their', 'they', 'them', 'your', 'our', 'its', 'all', 'can', 'but',
  'out', 'one', 'of', 'to', 'in', 'on', 'at', 'by', 'or', 'as', 'is',
  'it', 'be', 'been', 'book',
])
const tokens = (s: string): string[] =>
  norm(s).split(' ').filter(w => w.length >= 3 && !STOPWORDS.has(w))
const overlap = (a: string, b: string): number => {
  const ta = new Set(tokens(a))
  const tb = new Set(tokens(b))
  let hit = 0
  for (const w of ta) if (tb.has(w)) hit++
  return hit
}

const titleFromName = (name: string): string => {
  const base = path.basename(name)
  const ext = path.extname(base)
  return ext ? base.slice(0, -ext.length) : base
}

// everything in a hash dir except the known metadata files is the book
// file — older Readest versions stored books without an extension
const META_FILE = /^(cover\.(png|jpe?g|webp)|config\.json|nav\.json)$/i
const isBookFile = (name: string): boolean => {
  const flat = name.replace(/^Books\//, '').replace(/\/$/, '')
  return !flat.includes('/') ? false
    : !META_FILE.test(path.basename(flat))
}

export function importReadestBackup(dataDir: string, zipBuf: Uint8Array): ReadestImportReport {
  const report: ReadestImportReport = {
    imported: 0, skipped: [], annotations: 0, bookmarks: 0, tags: 0, progress: 0, zipBookFileCount: 0,
  }
  const files = unzipLimited(zipBuf, 6 * 1024 * 1024 * 1024, 50000)
  const library = parseJson<ReadestBook[]>(files['library.json'], 'library.json')
  // library.json is OPTIONAL: a plain zip of Readest's Books folder (no
  // manifest) imports every book as an orphan — that's the reliable way to
  // export a library Readest's own backup skipped books from
  if (library != null && !Array.isArray(library)) throw new Error('library.json is not a book list')

  const existing = new Map<string, string>(
    getDb().listBooks().map(b => [`${b.title.trim().toLowerCase()}|${b.author.trim().toLowerCase()}`, b.id]),
  )
  const tagIdsByName: Record<string, string> = {}
  // zip entries claimed by an imported book (prevents double imports)
  const usedEntries = new Set<string>()

  const ensureTag = (name: string): string => {
    const key = name.toLowerCase()
    let id = tagIdsByName[key]
    if (!id) {
      id = getDb().listTags().find(t => t.name.toLowerCase() === key)?.id ?? ''
    }
    if (!id) {
      id = randomUUID()
      getDb().insertTag({ id, name, created_at: Date.now() })
      report.tags++
    }
    tagIdsByName[key] = id
    return id
  }

  // a zip made by zipping the Readest data dir has a Books/ root prefix —
  // accept both layouts
  const hasEntry = (name: string): boolean =>
    files[name] != null || files[`Books/${name}`] != null
  const entryData = (name: string): Uint8Array | null =>
    files[name] ?? files[`Books/${name}`] ?? null

  // import one book directory: <prefix>bookfile + cover + config
  const importBookDir = (
    prefix: string,
    fileName: string | null,
    buffer: Uint8Array | null,
    title: string,
    author: string,
    extra: {
      metadata?: ReadestBook['metadata']
      readingStatus?: string
      tags?: string[]
      preferMetaTitle?: boolean
    } = {},
  ): boolean => {
    // orphan/raw imports: the EPUB's own metadata is cleaner than the
    // filename — pre-parse so the dedupe key matches the stored title
    let effectiveTitle = title
    let effectiveAuthor = author
    if (extra.preferMetaTitle && buffer && buffer.length > 4) {
      try {
        const meta = parseEpubMeta(buffer)
        if (meta?.title) effectiveTitle = meta.title
        if (meta?.author) effectiveAuthor = meta.author
      } catch { /* fall back to the filename title */ }
    }
    const key = `${effectiveTitle.trim().toLowerCase()}|${effectiveAuthor.trim().toLowerCase()}`
    const existingId = existing.get(key)
    const config = parseJson<ReadestConfig>(entryData(`${prefix}config.json`) ?? undefined, 'config.json')

    // already in the library: don't import the file again, but MERGE the
    // backup into the existing book (Readest's restore semantics): notes
    // always, progress when the backup is further along, and metadata/
    // status/tags only to fill missing fields
    if (existingId) {
      if (config) {
        if (Array.isArray(config.booknotes)) {
          for (const n of config.booknotes) importNoteRow(existingId, n, report)
        }
        const eb = getDb().getBook(existingId)
        const [cur = 0, total = 0] = Array.isArray(config.progress) ? config.progress : []
        if (eb) {
          const backupFraction = total > 0 ? Math.min(1, Math.max(0, cur / total)) : null
          if (backupFraction != null && (eb.progress_fraction ?? 0) < backupFraction) {
            getDb().setProgress(existingId, typeof config.location === 'string' ? config.location : null, backupFraction)
            report.progress++
          }
          const meta = extra.metadata ?? {}
          const language = typeof meta.language === 'string' ? meta.language
            : Array.isArray(meta.language) ? meta.language[0] : undefined
          const status = STATUS_MAP[extra.readingStatus ?? ''] ?? undefined
          const patch: {
            language?: string; publisher?: string; published_date?: string
            description?: string; series?: string; series_index?: number
            page_count?: number; status?: string
          } = {}
          if (!eb.language && language) patch.language = language
          if (!eb.publisher && meta.publisher) patch.publisher = meta.publisher
          if (!eb.published_date && meta.published) patch.published_date = meta.published
          if (!eb.description && meta.description) patch.description = meta.description
          if (!eb.series && meta.series) patch.series = meta.series
          if (eb.series_index == null && meta.seriesIndex != null) patch.series_index = meta.seriesIndex
          if (eb.page_count == null && meta.pageCount != null) patch.page_count = meta.pageCount
          if (!eb.status && status) patch.status = status
          if (Object.keys(patch).length) getDb().updateBookMeta(existingId, patch)
          if (Array.isArray(extra.tags)) {
            for (const t of extra.tags.slice(0, 20)) {
              const tag = t.trim()
              if (tag) getDb().addTagBook(ensureTag(tag), existingId)
            }
          }
        }
      }
      report.skipped.push({ title, reason: 'already in library (merged)' })
      return false
    }

    if (buffer && buffer.byteLength > MAX_BOOK_BYTES) {
      report.skipped.push({ title, reason: 'larger than 500 MB' })
      return false
    }
    const coverEntry = Object.entries(files).find(([n]) => {
      const flat = n.replace(/^Books\//, '')
      return flat.startsWith(prefix) && /\/cover\.(png|jpe?g|webp)$/i.test(flat)
    })
    const cover = coverEntry
      ? {
          data: coverEntry[1],
          mime: /\.png$/i.test(coverEntry[0]) ? 'image/png'
            : /\.webp$/i.test(coverEntry[0]) ? 'image/webp' : 'image/jpeg',
        }
      : undefined

    let book
    try {
      const result = importBookBuffer(
        dataDir,
        buffer ?? new Uint8Array(0),
        fileName ?? 'book.epub',
        { title: effectiveTitle, author: effectiveAuthor, cover, preferMetaTitle: extra.preferMetaTitle },
      )
      if (!result.ok) {
        report.skipped.push({ title, reason: result.error })
        return false
      }
      book = result.book
    } catch (err) {
      report.skipped.push({ title, reason: `import failed: ${err instanceof Error ? err.message : 'error'}` })
      return false
    }
    // metadata + status from the Readest library entry
    const meta = extra.metadata ?? {}
    const language = typeof meta.language === 'string' ? meta.language
      : Array.isArray(meta.language) ? meta.language[0] : undefined
    getDb().updateBookMeta(book.id, {
      language: language || undefined,
      publisher: meta.publisher ?? undefined,
      published_date: meta.published ?? undefined,
      description: meta.description ?? undefined,
      series: meta.series ?? undefined,
      series_index: meta.seriesIndex ?? undefined,
      page_count: meta.pageCount ?? undefined,
      status: STATUS_MAP[extra.readingStatus ?? ''] ?? undefined,
    })

    if (Array.isArray(extra.tags)) {
      for (const t of extra.tags.slice(0, 20)) {
        const tag = t.trim()
        if (tag) getDb().addTagBook(ensureTag(tag), book.id)
      }
    }

    if (config) {
      const [cur = 0, total = 0] = Array.isArray(config.progress) ? config.progress : []
      if (total > 0) {
        const fraction = Math.min(1, Math.max(0, cur / total))
        getDb().setProgress(book.id, typeof config.location === 'string' ? config.location : null, fraction)
        report.progress++
      }
      if (Array.isArray(config.booknotes)) {
        for (const n of config.booknotes) importNoteRow(book.id, n, report)
      }
    }
    // register the ACTUAL stored title/author — the dedupe key must match
    // what a future re-import will see (meta titles differ from filenames)
    existing.set(`${book.title.trim().toLowerCase()}|${book.author.trim().toLowerCase()}`, book.id)
    report.imported++
    return true
  }

  // all supported book files in the zip (normalized path)
  const bookFileEntries = Object.entries(files).filter(([name]) => {
    const ext = path.extname(name).toLowerCase()
    return SUPPORTED_EXTS.has(ext)
  })
  // any non-metadata file under a hash dir (extensionless books included)
  const bookFileEntriesAny = Object.entries(files).filter(([name]) => isBookFile(name))
  report.zipBookFileCount = bookFileEntriesAny.length

  for (const entry of library ?? []) {
    if (!entry?.hash) {
      report.skipped.push({ title: entry?.title ?? 'unknown', reason: 'no hash' })
      continue
    }
    const title = entry.title?.trim() || 'Untitled'
    const author = entry.author?.trim() ?? ''
    const prefix = `${entry.hash}/`

    // 1) the exact hash directory (with or without a Books/ root prefix) —
    // any non-metadata file counts (extensionless books from older Readest)
    let match: [string, Uint8Array] | null =
      bookFileEntriesAny.find(([name]) => name.replace(/^Books\//, '').startsWith(prefix)) ?? null
    // 2) title-based fallback: the zip dir hash drifted from library.json
    if (!match) {
      const t = norm(title)
      match = bookFileEntries.find(([name]) => {
        if (usedEntries.has(name)) return false
        const n = norm(path.basename(name))
        return n.length >= 4 && (n.includes(t) || t.includes(n))
      }) ?? null
    }
    if (!match) {
      // diagnostics: the closest-named book files in the zip (if any) — a
      // candidate here means the book IS in the backup under a different
      // name/hash and only needs a manual re-import; no candidates means
      // the file is genuinely absent (deleted in Readest, or Readest's
      // backup skipped an unreadable file)
      const t = tokens(title)
      const candidates = bookFileEntriesAny
        .filter(([name]) => !usedEntries.has(name))
        .map(([name]) => ({ name, score: overlap(name, title) }))
        .filter(c => c.score >= 2)
        .sort((a, b) => b.score - a.score)
        .slice(0, 2)
        .map(c => c.name.split('/').pop() ?? c.name)
      report.skipped.push({
        title,
        reason: candidates.length
          ? 'no file matched this title — found as a different filename:'
          : 'no book file in this backup (deleted in Readest, or the backup skipped an unreadable file)',
        ...(candidates.length ? { candidates } : {}),
      })
      continue
    }
    usedEntries.add(match[0])
    // the file may live under a DIFFERENT hash dir than library.json claims
    // (title fallback) — config.json and cover.png live NEXT to the file, so
    // the effective prefix is the matched file's own directory
    const matchFlat = match[0].replace(/^Books\//, '')
    const effPrefix = matchFlat.includes('/')
      ? `${matchFlat.split('/')[0]}/`
      : prefix
    importBookDir(effPrefix, path.basename(match[0]), match[1], title, author, {
      metadata: entry.metadata,
      readingStatus: entry.readingStatus,
      tags: entry.tags,
    })
  }

  // orphan hash dirs: files in the zip whose directory library.json does
  // not list (Readest's restore imports those too — e.g. books whose hash
  // changed after the backup was made). Loose EPUB/TXT files at the zip
  // root are orphans as well (a plain "zip my epubs" export).
  const claimedHashes = new Set((library ?? []).map(b => b.hash).filter((h): h is string => !!h))
  const orphans = new Map<string, [string, Uint8Array]>()
  // include root-level book files (loose exports): they're not in
  // bookFileEntriesAny (which requires a hash dir)
  const orphanScan: [string, Uint8Array][] = [
    ...bookFileEntriesAny,
    ...bookFileEntries.filter(([name]) => !name.includes('/')),
  ]
  for (const [name, data] of orphanScan) {
    if (usedEntries.has(name)) continue
    const flat = name.replace(/^Books\//, '')
    const dir = flat.split('/')[0] ?? ''
    if (!dir && !orphans.has('')) {
      orphans.set('', [name, data])
      continue
    }
    if (dir && !claimedHashes.has(dir) && !orphans.has(dir)) {
      orphans.set(dir, [name, data])
    }
  }
  for (const [dir, [name, data]] of orphans) {
    const title = titleFromName(name)
    // loose root files have no hash dir — '__loose__/' guarantees the
    // cover/config lookups inside importBookDir find nothing
    importBookDir(dir ? `${dir}/` : '__loose__/', path.basename(name), data, title, '', {
      preferMetaTitle: true,
    })
  }

  return report
}

export function importReadestAnnotations(bookId: string, jsonBuf: Uint8Array): ReadestImportReport {
  const report: ReadestImportReport = {
    imported: 0, skipped: [], annotations: 0, bookmarks: 0, tags: 0, progress: 0, zipBookFileCount: 0,
  }
  if (!getDb().getBook(bookId)) throw new Error('book not found')
  const data = parseJson<{
    $format?: string
    annotations?: ReadestBookNote[]
    progress?: [number, number]
    location?: string
  }>(jsonBuf, 'file')
  if (!data || data.$format !== 'readest-annotations') {
    throw new Error('Not a Readest annotations export (missing $format: readest-annotations)')
  }
  if (Array.isArray(data.annotations)) {
    for (const n of data.annotations) importNoteRow(bookId, n, report)
  }
  // restore the reading position only when the book has none (Readest does
  // the same on import — a local position must not be overwritten)
  const book = getDb().getBook(bookId)
  if (book && book.progress_cfi == null) {
    const [cur = 0, total = 0] = Array.isArray(data.progress) ? data.progress : []
    const cfi = typeof data.location === 'string' ? data.location : null
    if (total > 0 || cfi) {
      const fraction = total > 0 ? Math.min(1, Math.max(0, cur / total)) : null
      getDb().setProgress(book.id, cfi, fraction)
      report.progress++
    }
  }
  return report
}
