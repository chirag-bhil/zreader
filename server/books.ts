import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, writeFileSync, unlinkSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'
import multer from 'multer'
import { getDb, type BookRow, type MembershipRow, type TagMembershipRow } from './db.ts'
import { isMobi, parseEpubMeta, parseMobiMeta } from './meta.ts'
import { convertTxtToEpub } from './txt.ts'
import { readingPaceFor } from './readingPace.ts'
import { searchOpenLibrary } from './enrich.ts'

/** store an uploaded (or OPDS-downloaded) book buffer: TXT gets converted,
 *  EPUB gets metadata-parsed; returns the public book row */
export function importBookBuffer(
  dataDir: string,
  buffer: Uint8Array,
  originalname: string,
  opts: {
    title?: string
    author?: string
    cover?: { data: Uint8Array; mime: string }
    /** orphan/raw imports: trust the EPUB's own metadata over the filename */
    preferMetaTitle?: boolean
  } = {},
): { ok: true; book: BookRow } | { ok: false; error: string } {
  const id = randomUUID()
  const ext = path.extname(originalname).toLowerCase() || '.epub'
  const isMobiExt = ext === '.mobi' || ext === '.azw' || ext === '.azw3'

  // non-TXT uploads must be real EPUB archives (or MOBI/AZW — foliate can
  // read those natively) — a mislabeled download (an HTML error page, a
  // renamed PDF) would otherwise import "successfully" as an unreadable
  // book. For EPUBs the metadata parse IS the structural check (unzip +
  // container.xml + OPF): a truncated zip or 8 bytes of "PK" header fails
  // it, and so does any archive foliate itself could not open
  let meta = ext === '.txt'
    ? null
    : isMobiExt ? parseMobiMeta(buffer) : parseEpubMeta(buffer)
  const validBookFile = ext === '.txt'
    || (isMobiExt ? isMobi(buffer) : meta !== null)
  if (!validBookFile) {
    return { ok: false, error: isMobiExt ? 'This file is not a valid MOBI/AZW file' : 'This file is not a valid EPUB archive' }
  }

  let storeBuffer: Uint8Array = buffer
  let storeExt = ext
  let storeMime = ext === '.epub' ? 'application/epub+zip'
    : isMobiExt ? 'application/x-mobi8-ebook'
    : 'application/octet-stream'
  let txtTitle: string | null = null
  let txtAuthor: string | null = null

  if (ext === '.txt') {
    const conv = convertTxtToEpub(buffer, originalname)
    if (conv.chapterCount === 0) {
      return { ok: false, error: 'Could not find any chapters in this TXT file' }
    }
    storeBuffer = conv.epub
    storeExt = '.epub'
    storeMime = 'application/epub+zip'
    meta = conv.meta
    txtTitle = conv.meta?.title ?? null
    txtAuthor = conv.meta?.author ?? null
  }

  const relFile = `files/${id}${storeExt}`
  writeFileSync(path.join(dataDir, relFile), storeBuffer)

  // converted TXT metadata (《书名》-parsed title, 作者 author) wins over the
  // caller's fallback; for EPUBs the caller's values (client-parsed) are
  // equivalent, keep them as the source of truth — except for orphan/raw
  // imports where the EPUB's own metadata is cleaner than a filename
  const preferMeta = opts.preferMetaTitle === true
  const title = ext === '.txt'
    ? (txtTitle || opts.title || 'Untitled')
    : preferMeta
      ? (meta?.title || opts.title || 'Untitled')
      : (opts.title || meta?.title || 'Untitled')
  const author = ext === '.txt'
    ? (txtAuthor || opts.author || '')
    : preferMeta
      ? (meta?.author || opts.author || '')
      : (opts.author || meta?.author || '')

  let coverFile: string | null = null
  let coverMime: string | null = null
  if (opts.cover) {
    coverMime = opts.cover.mime
    const coverExt = coverMime === 'image/png' ? '.png' : '.jpg'
    coverFile = `covers/${id}${coverExt}`
    writeFileSync(path.join(dataDir, coverFile), opts.cover.data)
  } else if (meta?.cover) {
    coverMime = meta.cover.mime
    const coverExt = path.extname(coverMime === 'image/png' ? '.png'
      : coverMime === 'image/gif' ? '.gif'
      : coverMime === 'image/webp' ? '.webp'
      : coverMime === 'image/svg+xml' ? '.svg' : '.jpg')
    coverFile = `covers/${id}${coverExt}`
    writeFileSync(path.join(dataDir, coverFile), meta.cover.data)
  }

  const row: BookRow = {
    id,
    title,
    author,
    file: relFile,
    file_mime: storeMime,
    cover: coverFile,
    cover_mime: coverMime,
    size: storeBuffer.byteLength,
    // content_hash describes the STORED bytes (TXT: its converted EPUB —
    // the conversion embeds a fresh UUID, so identical TXT re-uploads are
    // not detectable; EPUB re-uploads, the common accident, are)
    content_hash: createHash('sha256').update(storeBuffer).digest('hex'),
    publisher: meta?.publisher ?? null,
    language: meta?.language ?? null,
    published_date: meta?.published_date ?? null,
    description: meta?.description ?? null,
    series: meta?.series ?? null,
    series_index: meta?.series_index ?? null,
    page_count: meta?.page_count ?? null,
    favorite: 0,
    status: null,
    meta_parsed: 1,
    progress_cfi: null,
    progress_fraction: null,
    created_at: Date.now(),
    updated_at: Date.now(),
  }
  try {
    getDb().insertBook(row)
  } catch (err) {
    // never leave the written files orphaned when the DB insert fails —
    // they'd sit in data/files forever, invisible to the library
    unlinkSync(path.join(dataDir, relFile))
    if (coverFile) {
      try { unlinkSync(path.join(dataDir, coverFile)) } catch { /* no cover */ }
    }
    throw err
  }
  return { ok: true, book: row }
}

function hashStoredBook(dataDir: string, row: BookRow): string | null {
  try {
    return createHash('sha256').update(readFileSync(path.join(dataDir, row.file))).digest('hex')
  } catch {
    return null
  }
}

/** Find a book whose stored bytes are identical to the incoming upload.
 *  Rows without a stored hash (pre-upgrade imports) are hashed once here
 *  and persisted, so the scan cost is paid at most once per book. */
export function findDuplicateByHash(dataDir: string, hash: string, size: number, isTxt: boolean): BookRow | null {
  // identical bytes always means identical size, so the size prefilter skips
  // hashing everything else — except TXT uploads, whose books.size holds the
  // CONVERTED epub (the same TXT converts to different bytes every time);
  // TXT checks match by hash across the whole library
  const candidates = isTxt ? getDb().listBooks() : getDb().listBooksBySize(size)
  for (const row of candidates) {
    if (row.content_hash === hash) return row
  }
  for (const row of candidates) {
    if (row.content_hash) continue
    const computed = hashStoredBook(dataDir, row)
    if (!computed) continue
    getDb().setContentHash(row.id, computed)
    if (computed === hash) return row
  }
  return null
}

export function booksRouter(dataDir: string) {
  const router = Router()
  const uploads = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 500 * 1024 * 1024 },
  })

  router.get('/books', (_req, res) => {
    const rows = getDb().listBooks()
    const memberships = getDb().listMemberships()
    res.json(toPublicList(rows, memberships))
  })

  router.get('/books/:id', async (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    try {
      const fresh = await backfillMeta(dataDir, row)
      const memberships = getDb().listMemberships()
      const tagMemberships = getDb().listTagMemberships()
      res.json(toPublic(fresh ?? row, memberships, tagMemberships))
    } catch (err) {
      console.warn('[books] metadata backfill failed', err instanceof Error ? err.message : err)
      const memberships = getDb().listMemberships()
      const tagMemberships = getDb().listTagMemberships()
      res.json(toPublic(row, memberships, tagMemberships))
    }
  })

  router.get('/books/:id/file', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    const file = path.join(dataDir, row.file)
    if (!existsSync(file)) return res.status(404).json({ error: 'file missing' })
    res.setHeader('Content-Type', row.file_mime || 'application/octet-stream')
    res.setHeader('Content-Length', String(row.size))
    res.sendFile(file)
  })

  router.get('/books/:id/cover', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row?.cover) return res.status(404).json({ error: 'no cover' })
    const file = path.join(dataDir, row.cover)
    if (!existsSync(file)) return res.status(404).json({ error: 'file missing' })
    res.setHeader('Content-Type', row.cover_mime ?? 'image/jpeg')
    // the file can change under the same URL (cover refresh) — revalidate via
    // the ETag instead of serving a stale cached copy
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(file)
  })

  // Android "Share to zreader" (PWA web share target): a shared EPUB/TXT
  // arrives as multipart POST and lands straight in the library
  router.post('/share-upload',
    uploads.single('file'),
    async (req, res) => {
      if (!req.file) return res.redirect('/?share=error')
      try {
        const result = importBookBuffer(dataDir, req.file.buffer, req.file.originalname)
        if (!result.ok) {
          return res.redirect(`/?share=error&msg=${encodeURIComponent(result.error)}`)
        }
        res.redirect(`/?share=ok&id=${encodeURIComponent(result.book.id)}`)
      } catch (err) {
        console.error('share-upload failed', err)
        res.redirect('/?share=error')
      }
    })

  router.post('/books',
    uploads.fields([
      { name: 'file', maxCount: 1 },
      { name: 'cover', maxCount: 1 },
    ]),
    async (req, res) => {
      const files = req.files as Record<string, Express.Multer.File[]> | undefined
      const bookFile = files?.file?.[0]
      if (!bookFile) return res.status(400).json({ error: 'no file' })

      try {
        const cover = files?.cover?.[0]
        const result = importBookBuffer(dataDir, bookFile.buffer, bookFile.originalname, {
          title: String(req.body.title ?? ''),
          author: String(req.body.author ?? ''),
          cover: cover ? { data: cover.buffer, mime: cover.mimetype || 'image/jpeg' } : undefined,
        })
        if (!result.ok) return res.status(400).json({ error: result.error })
        res.status(201).json(toPublic(result.book, [], []))
      } catch (err) {
        // importBookBuffer can throw after the file was already written
        // (disk full etc.) — surface it instead of a raw 500 HTML
        console.error('book import failed', err)
        res.status(500).json({ error: 'import failed' })
      }
    })

  // duplicate-upload check: the modal hashes the candidate file server-side
  // (crypto.subtle is unavailable on plain-HTTP LAN origins) and offers the
  // reader a choice before a second copy is created
  router.post('/books/duplicate-check', uploads.single('file'), (req, res) => {
    const bookFile = req.file
    if (!bookFile) return res.status(400).json({ error: 'no file' })
    const hash = createHash('sha256').update(bookFile.buffer).digest('hex')
    const isTxt = /\.txt$/i.test(bookFile.originalname)
    const match = findDuplicateByHash(dataDir, hash, bookFile.size, isTxt)
    res.json({
      duplicate: !!match,
      book: match ? { id: match.id, title: match.title, author: match.author } : null,
    })
  })

  // per-book reading settings (appearance overrides stored as JSON)
  router.get('/books/:id/settings', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    res.json({ settings: getDb().getBookSettings(row.id) })
  })

  router.put('/books/:id/settings', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    const patch = req.body?.settings
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return res.status(400).json({ error: 'settings object required' })
    }
    const merged = { ...getDb().getBookSettings(row.id), ...patch }
    // strip unknown/oversized values defensively
    for (const [key, value] of Object.entries(merged)) {
      if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') {
        delete merged[key]
      }
    }
    getDb().setBookSettings(row.id, merged)
    res.json({ settings: merged })
  })

  router.delete('/books/:id/settings', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    getDb().clearBookSettings(row.id)
    res.json({ ok: true })
  })

  // cover candidates for the picker: the OpenLibrary search returns several
  // matches and the old refresh silently took the first one — now the reader
  // sees the candidates and chooses (or goes back to the original)
  router.get('/books/:id/cover-search', async (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    try {
      const candidates = await searchOpenLibrary(`${row.title} ${row.author}`.trim())
      const covers = candidates
        .filter(c => typeof c.coverId === 'number' && c.coverId > 0)
        .slice(0, 8)
        .map(c => ({ coverId: c.coverId, title: c.title, author: c.author, year: c.year }))
      // the picker's "restore original" action is only real when a snapshot
      // of the imported cover exists
      const coversDir = path.join(dataDir, 'covers')
      const hasOriginal = existsSync(coversDir)
        && readdirSync(coversDir).some(f => f.startsWith(`${row.id}-original.`))
      res.json({ candidates: covers, hasOriginal })
    } catch (err) {
      console.warn('Cover search failed', err)
      res.status(502).json({ error: 'cover lookup failed' })
    }
  })

  // same-origin preview proxy — the CSP blocks hotlinking
  // covers.openlibrary.org, so picker thumbnails ride the app's own origin
  router.get('/cover-preview/:coverId', async (req, res) => {
    const coverId = Number(req.params.coverId)
    if (!Number.isInteger(coverId) || coverId <= 0 || coverId > 9_999_999_999) {
      return res.status(400).json({ error: 'invalid cover id' })
    }
    try {
      const img = await fetch(`https://covers.openlibrary.org/b/id/${coverId}-M.jpg`,
        { signal: AbortSignal.timeout(15_000) })
      if (!img.ok) return res.status(404).json({ error: 'no cover' })
      const buffer = Buffer.from(await img.arrayBuffer())
      // OpenLibrary serves a ~43-byte blank GIF for ids without a real image
      if (buffer.length < 1000) return res.status(404).json({ error: 'no cover' })
      res.setHeader('Content-Type', img.headers.get('content-type') ?? 'image/jpeg')
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable')
      res.send(buffer)
    } catch (err) {
      console.warn('Cover preview failed', err)
      res.status(502).json({ error: 'cover preview failed' })
    }
  })

  router.post('/books/:id/cover-refresh', async (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    // the picker passes the OpenLibrary cover id it previewed; without one the
    // legacy first-match search applies (older clients keep working)
    const requested = Number(req.body?.coverId)
    try {
      let coverId = Number.isInteger(requested) && requested > 0 ? requested : undefined
      if (!coverId) {
        const query = encodeURIComponent(`${row.title} ${row.author}`.trim())
        const resp = await fetch(`https://openlibrary.org/search.json?q=${query}&fields=cover_i&limit=5`,
          { signal: AbortSignal.timeout(15_000) })
        if (!resp.ok) return res.status(502).json({ error: 'cover lookup failed' })
        const data = await resp.json() as { docs?: { cover_i?: number }[] }
        coverId = data.docs?.find(d => d.cover_i)?.cover_i
      }
      if (!coverId) return res.status(404).json({ error: 'no cover found' })
      const img = await fetch(`https://covers.openlibrary.org/b/id/${coverId}-L.jpg`,
        { signal: AbortSignal.timeout(15_000) })
      if (!img.ok) return res.status(502).json({ error: 'cover download failed' })
      const buffer = Buffer.from(await img.arrayBuffer())
      if (buffer.length < 1000) return res.status(404).json({ error: 'no cover found' })
      // snapshot the original cover so the reader can always go back — only
      // the FIRST overwrite copies it, so the true original survives any
      // number of refreshes
      if (row.cover && !row.cover.endsWith('-ol.jpg')) {
        const original = path.join(dataDir, row.cover)
        const backup = `covers/${row.id}-original${path.extname(row.cover) || '.jpg'}`
        if (existsSync(original) && !existsSync(path.join(dataDir, backup))) {
          try { copyFileSync(original, path.join(dataDir, backup)) } catch (copyErr) {
            console.warn('[books] original cover backup failed', copyErr)
          }
        }
      }
      const coverFile = `covers/${row.id}-ol.jpg`
      writeFileSync(path.join(dataDir, coverFile), buffer)
      getDb().setCover(row.id, coverFile, 'image/jpeg')
      const memberships = getDb().listMemberships()
      const tagMemberships = getDb().listTagMemberships()
      res.json(toPublic(getDb().getBook(row.id)!, memberships, tagMemberships))
    } catch (err) {
      console.warn('Cover refresh failed', err)
      res.status(502).json({ error: 'cover refresh failed' })
    }
  })

  // back to the cover the book was imported with
  router.post('/books/:id/cover-restore', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    const memberships = getDb().listMemberships()
    const tagMemberships = getDb().listTagMemberships()
    try {
      const coversDir = path.join(dataDir, 'covers')
      const backups = existsSync(coversDir)
        ? readdirSync(coversDir).filter(f => f.startsWith(`${row.id}-original.`))
        : []
      if (backups.length) {
        const rel = `covers/${backups[0]!}`
        const ext = path.extname(backups[0]!).toLowerCase()
        const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
        if (row.cover?.endsWith('-ol.jpg')) {
          try { unlinkSync(path.join(dataDir, row.cover)) } catch { /* already gone */ }
        }
        getDb().setCover(row.id, rel, mime)
      } else if (row.cover?.endsWith('-ol.jpg')) {
        // no original ever existed — the book was imported without a cover
        getDb().setCover(row.id, '', '')
        try { unlinkSync(path.join(dataDir, row.cover)) } catch { /* already gone */ }
      } else {
        // already the original (or no cover at all) — nothing to do
        return res.json(toPublic(row, memberships, tagMemberships))
      }
      res.json(toPublic(getDb().getBook(row.id)!, memberships, tagMemberships))
    } catch (err) {
      console.warn('Cover restore failed', err)
      res.status(502).json({ error: 'cover restore failed' })
    }
  })

  router.patch('/books/:id', (req, res) => {
    const existing = getDb().getBook(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const b = req.body ?? {}
    const str = (v: unknown): string | null | undefined =>
      v === undefined ? undefined : typeof v === 'string' ? (v.trim() || null) : null
    // undefined means "the caller said nothing about this field" — it must be
    // left alone. Treating it as null wiped a book's reading status and its
    // series index on every partial patch, and toggling a favourite in the
    // library sends exactly that shape ({favorite} only).
    getDb().updateBookMeta(req.params.id, {
      title: str(b.title) ?? undefined,
      author: str(b.author) ?? undefined,
      publisher: str(b.publisher),
      language: str(b.language),
      published_date: str(b.published_date),
      description: str(b.description),
      series: str(b.series),
      series_index: b.series_index === undefined
        ? undefined
        : b.series_index === null || b.series_index === ''
          ? null
          : Number.isFinite(Number(b.series_index)) ? Number(b.series_index) : null,
      favorite: b.favorite === undefined ? undefined : b.favorite ? 1 : 0,
      status: b.status === undefined
        ? undefined
        : typeof b.status === 'string' && b.status.trim() ? b.status.trim() : null,
    })
    const memberships = getDb().listMemberships()
    const tagMemberships = getDb().listTagMemberships()
    res.json(toPublic(getDb().getBook(req.params.id)!, memberships, tagMemberships))
  })

  router.patch('/books/:id/progress', (req, res) => {
    const existing = getDb().getBook(req.params.id)
    if (!existing) return res.status(404).json({ error: 'not found' })
    const { cfi, fraction } = req.body ?? {}
    const cfiValue = typeof cfi === 'string' && cfi ? cfi : null
    const fracValue = typeof fraction === 'number' && Number.isFinite(fraction)
      ? Math.min(1, Math.max(0, fraction))
      : null
    getDb().setProgress(req.params.id, cfiValue, fracValue)
    res.json({ ok: true })
  })

  // The finish line: called once when the reader first reaches the end. Sets
  // the sticky completed_at (idempotent) and returns everything the
  // completion moment shows — measured history, not guesses. Recording the
  // completion never changes the status (the reader chooses that) and never
  // restricts the book: it stays openable, re-readable and fully annotated.
  router.post('/books/:id/complete', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    const { firstCompletion, completed_at } = getDb().completeBook(row.id)
    const stats = getDb().getBookCompletionStats(row.id)
    const next = getDb().getNextInSeries(row.id)
    res.json({
      firstCompletion,
      completedAt: completed_at,
      totalSeconds: stats.seconds,
      activeDays: stats.days,
      highlights: stats.highlights,
      nextInSeries: next
        ? {
            id: next.id,
            title: next.title,
            author: next.author,
            seriesIndex: next.series_index,
            coverUrl: next.cover ? `/api/books/${next.id}/cover` : null,
            progressFraction: next.progress_fraction,
          }
        : null,
    })
  })

  // lightweight progress read for multi-device sync — the reader fetches
  // this on open so a book continued on another device resumes there (the
  // library list copy can be minutes old)
  router.get('/books/:id/progress', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    const measuredByBook = new Map(getDb().getReadingPaces().map(pace => [pace.book_id, {
      seconds: Number(pace.seconds) || 0,
      fraction: Number(pace.fraction) || 0,
    }]))
    res.json({
      cfi: row.progress_cfi,
      fraction: row.progress_fraction,
      updated_at: row.updated_at,
      // real pace for the "N min left" estimates — null until the reader has
      // enough history, in which case the client keeps its flat default
      secondsPerBook: readingPaceFor(row.id, measuredByBook),
    })
  })

  router.delete('/books/:id', (req, res) => {
    const row = getDb().getBook(req.params.id)
    if (!row) return res.status(404).json({ error: 'not found' })
    // unlink files first, then the row: a failed unlink must not leave a
    // half-deleted book (DB gone, files orphaned)
    for (const rel of [row.file, row.cover]) {
      if (rel) {
        const f = path.join(dataDir, rel)
        try {
          if (existsSync(f)) unlinkSync(f)
        } catch (err) {
          console.warn('[books] failed to unlink', rel, err instanceof Error ? err.message : err)
        }
      }
    }
    getDb().deleteBook(req.params.id)
    res.json({ ok: true })
  })

  return router
}

export function toPublic(
  row: BookRow,
  memberships: MembershipRow[] = [],
  tagMemberships: TagMembershipRow[] = [],
) {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    size: row.size,
    mime: row.file_mime,
    publisher: row.publisher,
    language: row.language,
    published_date: row.published_date,
    description: row.description,
    series: row.series,
    series_index: row.series_index,
    page_count: row.page_count,
    favorite: !!row.favorite,
    status: row.status,
    collections: memberships
      .filter(m => m.book_id === row.id)
      .map(m => m.collection_id),
    tags: tagMemberships
      .filter(m => m.book_id === row.id)
      .map(m => m.tag_id),
    created_at: row.created_at,
    // bumped only by progress saves — the "last read" timestamp the
    // library's Recently-read sort and launch resume rely on
    updated_at: row.updated_at,
    progress_cfi: row.progress_cfi,
    progress_fraction: row.progress_fraction,
    // the one-time "reached the end" timestamp — purely informational; a
    // finished book stays openable, re-readable and fully annotated
    completed_at: row.completed_at ?? null,
    cover_url: row.cover ? `/api/books/${row.id}/cover` : null,
    file_url: `/api/books/${row.id}/file`,
  }
}

function toPublicList(rows: BookRow[], memberships: MembershipRow[]) {
  const tagMemberships = getDb().listTagMemberships()
  return rows.map(row => toPublic(row, memberships, tagMemberships))
}

async function backfillMeta(dataDir: string, row: BookRow): Promise<BookRow | null> {
  // only books uploaded before metadata parsing existed (language null) or
  // stored without any parseable meta need re-parsing — converted TXT books
  // and post-meta EPUB uploads are already fully populated
  if (row.meta_parsed || row.publisher != null || row.language != null
    || !row.file.toLowerCase().endsWith('.epub')) return null
  const file = path.join(dataDir, row.file)
  if (!existsSync(file)) return null
  let meta
  try {
    // async read so a legacy multi-hundred-MB book doesn't block the event
    // loop (all API requests, TTS and streams stall during sync disk I/O)
    meta = parseEpubMeta(await readFile(file))
  } catch (err) {
    console.warn('Failed to parse metadata for', row.id, err)
    // a book that cannot be parsed must not be re-unzipped on every open
    getDb().markMetaParsed(row.id)
    return null
  }
  if (!meta) {
    getDb().markMetaParsed(row.id)
    return null
  }
  getDb().updateBookMeta(row.id, {
    title: meta.title ?? undefined,
    author: meta.author ?? undefined,
    publisher: meta.publisher,
    language: meta.language,
    published_date: meta.published_date,
    description: meta.description,
    series: meta.series,
    series_index: meta.series_index,
    page_count: meta.page_count,
  })
  getDb().markMetaParsed(row.id)
  if (meta.cover && !row.cover) {
    const coverExt = path.extname(meta.cover.mime === 'image/png' ? '.png'
      : meta.cover.mime === 'image/gif' ? '.gif'
      : meta.cover.mime === 'image/webp' ? '.webp'
      : meta.cover.mime === 'image/svg+xml' ? '.svg' : '.jpg')
    const coverFile = `covers/${row.id}${coverExt}`
    writeFileSync(path.join(dataDir, coverFile), meta.cover.data)
    getDb().setCover(row.id, coverFile, meta.cover.mime)
  }
  return getDb().getBook(row.id) ?? null
}