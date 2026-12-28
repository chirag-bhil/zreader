import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from './db.ts'
import { findDuplicateByHash, importBookBuffer } from './books.ts'

const { zipSync, strToU8 } = createRequire(import.meta.url)('fflate') as {
  zipSync: (data: Record<string, unknown>) => Uint8Array
  strToU8: (s: string) => Uint8Array
}

const dirs: string[] = []

afterEach(async () => {
  closeDb()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** a throwaway data dir with the subdirectories index.ts normally creates */
async function makeDataDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  await mkdir(path.join(dir, 'files'), { recursive: true })
  initDb(dir)
  return dir
}

/** a real minimal EPUB: importBookBuffer runs the metadata parse as its
 *  structural check, so the archive has to actually open */
function makeEpub(title: string, unique: string): Uint8Array {
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }] as unknown,
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bid">urn:uuid:${title.toLowerCase().replace(/[^a-z]+/g, '-')}-${unique}</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>Test Author</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-10-31T00:00:00Z</meta>
  </metadata>
  <manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`),
    'OEBPS/ch1.xhtml': strToU8(`<?xml version="1.0"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>Chapter text.</p></body></html>`),
  }) as Uint8Array
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('duplicate upload detection', () => {
  it('stores the hash of the stored bytes when a book is imported', async () => {
    const dir = await makeDataDir('zreader-dup-')
    const db = getDb()
    const bytes = makeEpub('First Book', 'one')

    const result = importBookBuffer(dir, bytes, 'first.epub')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(db.getBook(result.book.id)!.content_hash).toBe(sha256(bytes))
  })

  it('finds an identical re-upload by hash, and only that book', async () => {
    const dir = await makeDataDir('zreader-dup-')
    const db = getDb()
    const bytes = makeEpub('First Book', 'one')
    const again = makeEpub('Second Book', 'two')

    const first = importBookBuffer(dir, bytes, 'first.epub')
    importBookBuffer(dir, again, 'second.epub')
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const hash = sha256(bytes)

    // same bytes → the same book comes back
    expect(findDuplicateByHash(dir, hash, bytes.byteLength, false)?.id).toBe(first.book.id)
    // different bytes → no match, even with the same size prefilter relaxed
    expect(findDuplicateByHash(dir, sha256(again), 1e9, false)).toBeNull()
  })

  it('hashes a legacy row lazily, persists the result, and matches it once hashed', async () => {
    const dir = await makeDataDir('zreader-dup-')
    const db = getDb()
    const bytes = makeEpub('Legacy Book', 'legacy')

    const imported = importBookBuffer(dir, bytes, 'old.epub')
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    // simulate a pre-upgrade row: no stored hash
    db.setContentHash(imported.book.id, '')
    expect(db.getBook(imported.book.id)!.content_hash).toBe('')

    expect(findDuplicateByHash(dir, sha256(bytes), bytes.byteLength, false)?.id).toBe(imported.book.id)
    // the backfill persisted the hash — the next check is a direct hit
    expect(db.getBook(imported.book.id)!.content_hash).toBe(sha256(bytes))
    expect(findDuplicateByHash(dir, sha256(bytes), bytes.byteLength, false)?.id).toBe(imported.book.id)
  })

  it('does not match a different book of the same size', async () => {
    const dir = await makeDataDir('zreader-dup-')
    const db = getDb()
    const a = importBookBuffer(dir, makeEpub('Alpha Book', 'aaa'), 'a.epub')
    // same length: the UUIDs are fixed-width, only letters differ
    const b = importBookBuffer(dir, makeEpub('Alpha Booj', 'aaa'), 'b.epub')
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    const hashB = db.getBook(b.book.id)!.content_hash!
    const found = findDuplicateByHash(dir, hashB, db.getBook(a.book.id)!.size, false)
    // same size, different bytes: only b matches — never a
    expect(found?.id).toBe(b.book.id)
  })
})

describe('pace re-measure', () => {
  it('starts the measurement over from the current position', async () => {
    await makeDataDir('zreader-pace-reset-')
    const db = getDb()

    db.recordReadingPace('b', 600, 0.2)
    db.recordReadingPace('b', 600, 0.3, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 240, fraction: 0.1 }])

    db.resetBookPace('b', 0.58)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 0, fraction: 0 }])
    // new heartbeats measure fresh from the new baseline
    db.recordReadingPace('b', 120, 0.6, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'b', seconds: 120, fraction: 0.02 }])
  })

  it('creates the row when none exists yet', async () => {
    await makeDataDir('zreader-pace-reset-')
    const db = getDb()
    db.resetBookPace('fresh', 0.4)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'fresh', seconds: 0, fraction: 0 }])
    db.recordReadingPace('fresh', 60, 0.41, 0.15)
    expect(db.getReadingPaces()).toEqual([{ book_id: 'fresh', seconds: 60, fraction: 0.01 }])
  })
})
