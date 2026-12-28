import { DatabaseSync } from 'node:sqlite'
import {
  createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Router } from 'express'
import multer from 'multer'
import { Zip, ZipPassThrough, strToU8 } from 'fflate'
import { unzipLimited } from './unzip.ts'
import { closeDb, getDb, initDb } from './db.ts'

/* Library backup + restore. The backup is a zip of the whole data dir:
   a VACUUM INTO snapshot of zreader.db (consistent even with the live
   connection open), the books/covers/fonts, and a manifest. Restore
   swaps the DB under the running server (close → replace → reopen with
   rollback on failure) then overwrites the file dirs. */

interface BackupManifest {
  app: string
  version: number
  createdAt: number
  secretsRedacted: boolean
  counts: { books: number; files: number; covers: number; fonts: number }
}

const MANIFEST_APP = 'zreader'
const MANIFEST_VERSION = 2
const DATA_DIRS = ['files', 'covers', 'fonts'] as const

function walkFiles(dir: string): { rel: string; abs: string }[] {
  if (!existsSync(dir)) return []
  const out: { rel: string; abs: string }[] = []
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()!
    for (const name of readdirSync(cur)) {
      const abs = path.join(cur, name)
      if (statSync(abs).isDirectory()) {
        stack.push(abs)
      } else {
        // forward slashes ALWAYS in the archive — Windows path.relative
        // yields backslash names that the restore validation rejects
        out.push({ rel: path.relative(dir, abs).split(path.sep).join('/'), abs })
      }
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

async function zipAddFile(zip: Zip, name: string, abs: string): Promise<void> {
  const entry = new ZipPassThrough(name)
  zip.add(entry)
  await new Promise<void>((resolve, reject) => {
    const rs = createReadStream(abs)
    rs.on('data', (d: string | Buffer) => {
      const buf = typeof d === 'string' ? Buffer.from(d) : d
      entry.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), false)
    })
    rs.on('end', () => {
      entry.push(new Uint8Array(), true)
      resolve()
    })
    rs.on('error', reject)
  })
}

function redactBackupSecrets(snapshotPath: string): void {
  const snapshot = new DatabaseSync(snapshotPath)
  try {
    const row = snapshot.prepare('SELECT value FROM app_settings WHERE key = ?').get('ai') as
      | { value: string }
      | undefined
    if (!row) return
    let value: Record<string, unknown>
    try {
      const parsed = JSON.parse(row.value) as unknown
      value = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {}
    } catch {
      value = {}
    }
    if (typeof value.apiKey === 'string') value.apiKey = ''
    snapshot.prepare('UPDATE app_settings SET value = ? WHERE key = ?').run(JSON.stringify(value), 'ai')
  } finally {
    snapshot.close()
  }
}

export async function createBackup(dataDir: string): Promise<{ path: string; size: number }> {
  const outPath = path.join(tmpdir(), `zreader-backup-${Date.now()}.zip`)
  const out = createWriteStream(outPath)
  const snapPath = path.join(tmpdir(), `zreader-snap-${Date.now()}.db`)
  let ok = false
  try {
    // consistent DB copy via VACUUM INTO (safe while the live DB is in WAL)
    const snap = new DatabaseSync(path.join(dataDir, 'zreader.db'), { readOnly: true })
    try {
      snap.exec(`VACUUM INTO '${snapPath.replaceAll("'", "''")}'`)
    } finally {
      snap.close()
    }
    redactBackupSecrets(snapPath)

    const entries: { name: string; abs: string }[] = []
    const counts: BackupManifest['counts'] = { books: 0, files: 0, covers: 0, fonts: 0 }
    for (const dir of DATA_DIRS) {
      const walked = walkFiles(path.join(dataDir, dir))
      counts[dir] = walked.length
      for (const f of walked) entries.push({ name: `${dir}/${f.rel}`, abs: f.abs })
    }
    counts.books = getDb().listBooks().length

    const manifest: BackupManifest = {
      app: MANIFEST_APP,
      version: MANIFEST_VERSION,
      createdAt: Date.now(),
      secretsRedacted: true,
      counts,
    }

    // respect the writable's backpressure: the fflate callback is sync, so
    // chunks that don't fit are queued and pumped on 'drain' instead of
    // buffering unboundedly inside the stream
    const writeQueue: Uint8Array[] = []
    let pumping = false
    const pump = () => {
      if (pumping) return
      pumping = true
      const next = writeQueue.shift()
      if (!next) {
        pumping = false
        return
      }
      if (!out.write(next)) {
        out.once('drain', () => {
          pumping = false
          pump()
        })
      } else {
        pumping = false
        pump()
      }
    }

    await new Promise<void>((resolve, reject) => {
      const zip = new Zip((err, chunk, final) => {
        if (err) {
          reject(err)
          return
        }
        if (chunk) {
          writeQueue.push(chunk)
          pump()
        }
        if (final) resolve()
      })
      const add = async () => {
        const m = new ZipPassThrough('manifest.json')
        zip.add(m)
        m.push(strToU8(JSON.stringify(manifest)), true)
        await zipAddFile(zip, 'zreader.db', snapPath)
        for (const e of entries) await zipAddFile(zip, e.name, e.abs)
      }
      add().then(() => zip.end(), reject)
    })
    while (writeQueue.length) {
      await new Promise<void>(r => out.once('drain', () => r()))
    }
    out.end()
    await new Promise<void>((resolve, reject) => {
      out.on('finish', resolve)
      out.on('error', reject)
    })
    ok = true
    return { path: outPath, size: statSync(outPath).size }
  } finally {
    rmSync(snapPath, { force: true })
    // a failed backup (stream error, missing file mid-walk) must not leave
    // a partial zip or snapshot behind in tmp
    if (!ok) rmSync(outPath, { force: true })
  }
}

export interface RestoreResult {
  books: number
  files: number
  covers: number
  fonts: number
}

export function restoreBackup(dataDir: string, zipBuf: Uint8Array): RestoreResult {
  let files: Record<string, Uint8Array>
  try {
    files = unzipLimited(zipBuf, MAX_RESTORE_BYTES, MAX_RESTORE_ENTRIES)
  } catch {
    throw new Error('Not a valid zip archive')
  }
  const manifestText = files['manifest.json']
  const dbData = files['zreader.db']
  if (!manifestText || !dbData) {
    throw new Error('Not a zreader backup (manifest.json or zreader.db missing)')
  }
  let manifest: BackupManifest
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestText)) as BackupManifest
  } catch {
    throw new Error('Backup manifest is corrupted')
  }
  if (manifest.app !== MANIFEST_APP) {
    throw new Error('Not a zreader backup')
  }

  // ---- validate EVERYTHING before touching the live database ----
  // (a bad zip must never be able to swap the DB, let alone delete the
  // pre-restore copy — validation happens first, mutation second)
  const dataRoot = path.resolve(dataDir)
  for (const dir of DATA_DIRS) {
    for (const [name] of Object.entries(files)) {
      if (!name.startsWith(`${dir}/`)) continue
      if (name.includes('..') || name.includes('\\')) {
        throw new Error(`Backup contains an unsafe file path: ${name}`)
      }
      const target = path.resolve(dataDir, name)
      if (!target.startsWith(dataRoot + path.sep)) {
        throw new Error(`Backup contains an unsafe file path: ${name}`)
      }
    }
  }
  // a real SQLite database starts with this 16-byte magic header — anything
  // else is garbage that would silently wipe the library on "restore"
  const SQLITE_MAGIC = new Uint8Array([
    0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66,
    0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
  ])
  if (dbData.length < 16 || !SQLITE_MAGIC.every((b, i) => dbData[i] === b)) {
    throw new Error('The backup database is not a valid SQLite file')
  }

  // ---- swap the database with rollback ----
  const dbPath = path.join(dataDir, 'zreader.db')
  const oldPath = `${dbPath}.pre-restore`
  closeDb()
  if (existsSync(oldPath)) rmSync(oldPath, { force: true })
  if (existsSync(dbPath)) renameSync(dbPath, oldPath)
  rmSync(`${dbPath}-wal`, { force: true })
  rmSync(`${dbPath}-shm`, { force: true })
  writeFileSync(dbPath, dbData)
  try {
    initDb(dataDir)
    getDb().listBooks()
  } catch (err) {
    closeDb()
    rmSync(dbPath, { force: true })
    rmSync(`${dbPath}-wal`, { force: true })
    rmSync(`${dbPath}-shm`, { force: true })
    if (existsSync(oldPath)) renameSync(oldPath, dbPath)
    initDb(dataDir)
    throw new Error('Restore failed — the backup database could not be opened')
  }
  rmSync(oldPath, { force: true })

  // ---- restore book / cover / font files (overwrites existing) ----
  // the DB is already swapped — if a file write fails midway, put the old
  // DB back and remove the partially-written files so the library is never
  // left half-restored (the old DB must stay until the files are done)
  const written: string[] = []
  try {
    for (const dir of DATA_DIRS) {
      for (const [name, data] of Object.entries(files)) {
        if (!name.startsWith(`${dir}/`)) continue
        const target = path.resolve(dataDir, name)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, data)
        written.push(target)
      }
    }
  } catch (err) {
    closeDb()
    rmSync(dbPath, { force: true })
    rmSync(`${dbPath}-wal`, { force: true })
    rmSync(`${dbPath}-shm`, { force: true })
    for (const t of written) rmSync(t, { force: true })
    if (existsSync(oldPath)) renameSync(oldPath, dbPath)
    initDb(dataDir)
    throw new Error('Restore failed — book files could not be written')
  }
  rmSync(oldPath, { force: true })
  return manifest.counts
}

const MAX_RESTORE_BYTES = 4 * 1024 * 1024 * 1024
const MAX_RESTORE_ENTRIES = 50000

export function backupRouter(dataDir: string) {
  const router = Router()
  const uploads = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 },
  })

  router.get('/backup', async (_req, res) => {
    try {
      const { path: zipPath, size } = await createBackup(dataDir)
      res.setHeader('Content-Type', 'application/zip')
      res.setHeader('Content-Disposition', 'attachment; filename="zreader-backup.zip"')
      res.setHeader('Content-Length', String(size))
      const rs = createReadStream(zipPath)
      rs.pipe(res)
      rs.on('close', () => rmSync(zipPath, { force: true }))
      res.on('close', () => rmSync(zipPath, { force: true }))
    } catch (err) {
      console.warn('[backup] export failed', err instanceof Error ? err.message : err)
      res.status(500).json({ error: 'Backup failed' })
    }
  })

  router.post('/backup/restore', uploads.single('file'), (req, res) => {
    const file = req.file
    if (!file) return res.status(400).json({ error: 'no file' })
    try {
      const counts = restoreBackup(dataDir, new Uint8Array(file.buffer))
      res.json({ ok: true, ...counts })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Restore failed'
      res.status(400).json({ error: msg })
    }
  })

  return router
}
