import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import { closeDb, initDb } from './db.ts'
import { booksRouter } from './books.ts'
import { notebookRouter } from './notebook.ts'
import { collectionsRouter } from './collections.ts'
import { tagsRouter } from './tags.ts'
import { fontsRouter } from './fonts.ts'
import { ttsRouter } from './tts.ts'
import { aidsRouter } from './aids.ts'
import { aiRouter } from './ai.ts'
import { aiIndexRouter } from './aiIndex.ts'
import { charactersRouter } from './aiCharacters.ts'
import { characterJobsRouter } from './aiJobs.ts'
import { aiDialogueRouter } from './aiDialogue.ts'
import { proofreadRouter } from './proofread.ts'
import { moodRouter } from './mood.ts'
import { musicRouter } from './music.ts'
import { opdsRouter } from './opds.ts'
import { backupRouter } from './backup.ts'
import { statsRouter } from './stats.ts'
import { exportRouter } from './export.ts'
import { enrichRouter } from './enrich.ts'
import { discoverRouter } from './discover.ts'
import { webdavRouter } from './webdav.ts'
import { importsRouter } from './imports.ts'
const port = Number(process.env.PORT ?? 4000)
// data always lives next to the server, whatever the process cwd is — a
// cwd-relative path would silently create a second empty library
const rootDir = import.meta.dirname
const dataDir = process.env.ZREADER_DATA ?? path.resolve(rootDir, '..', 'data')

for (const dir of ['files', 'covers', 'fonts', 'backups']) {
  mkdirSync(path.join(dataDir, dir), { recursive: true })
}
initDb(dataDir)

export const app = express()

app.disable('x-powered-by')
app.use('/api', (_req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // same-origin only: the app is served from this server and the PWA is
  // registered on the same origin, so cross-origin API access (which would
  // let any website read/delete the library) is never legitimate
  next()
})
app.use((req, res, next) => {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    return res.sendStatus(204)
  }
  next()
})
// larger parsers must run BEFORE the global one (the global 100kb cap
// would 413 these requests): the AI book-index push carries whole books,
// and summaries cap at 60k UTF-16 chars client-side (~180k bytes of CJK text)
app.use('/api/ai/index', express.json({ limit: '32mb' }))
app.use('/api/ai/summarize', express.json({ limit: '2mb' }))
app.use(express.json())

// optional shared access token for exposed deployments: set
// ZREADER_TOKEN=<secret> in the environment and every /api request must
// send it as `Authorization: Bearer <secret>` (the PWA stores it in
// localStorage 'zreader.token' and sends it automatically; a wrong or
// missing token gets a 401 that the client answers with a prompt)
const token = process.env.ZREADER_TOKEN
if (token) {
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return next()
    const header = req.headers.authorization ?? ''
    const sent = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (sent !== token) {
      res.setHeader('WWW-Authenticate', 'Bearer')
      return res.status(401).json({ error: 'unauthorized' })
    }
    next()
  })
}

app.use('/api', booksRouter(dataDir))
app.use('/api', notebookRouter())
app.use('/api', collectionsRouter())
app.use('/api', tagsRouter())
app.use('/api', fontsRouter(dataDir))
app.use('/api', ttsRouter())
app.use('/api', aidsRouter())
app.use('/api', aiRouter())
app.use('/api', aiIndexRouter())
app.use('/api', charactersRouter())
app.use('/api', characterJobsRouter())
app.use('/api', aiDialogueRouter())
app.use('/api', proofreadRouter())
app.use('/api', moodRouter())
app.use('/api', musicRouter(dataDir))
app.use('/api', opdsRouter(dataDir))
app.use('/api', backupRouter(dataDir))
app.use('/api', statsRouter())
app.use('/api', exportRouter())
app.use('/api', enrichRouter())
app.use('/api', discoverRouter())
app.use('/api', webdavRouter(dataDir))
app.use('/api', importsRouter(dataDir))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

// JSON error contract: never let errors escape as HTML pages
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err as { code?: string; type?: string; message?: string }
  if (e?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'request too large' })
  }
  if (e?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'file too large' })
  }
  if (e instanceof SyntaxError) {
    return res.status(400).json({ error: 'malformed request body' })
  }
  console.warn('[api] error:', e?.message ?? String(err))
  res.status(500).json({ error: 'internal server error' })
})

const dist = path.resolve(rootDir, '..', 'client/dist')
if (existsSync(dist)) {
  // the app shell gets the same tight CSP as the API (the SPA is
  // strictly same-origin: fonts/images/audio all come from this server)
  app.use((_req, res, next) => {
    // blob: in style-src — foliate-js resolves every EPUB stylesheet to a
    // blob: URL inside the sandboxed section iframe; without it every book
    // renders without its own CSS ('self' does not match blob: in Chrome).
    // blob: in connect-src — the media viewers re-mint section image blob
    // URLs (fetch → own object URL) so a background page-turn can't revoke
    // them mid-view; a blob: fetch makes no network request, so this adds
    // no egress channel.
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob:; script-src 'self'; connect-src 'self' blob:; frame-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'")
    next()
  })
  // hashed bundles are immutable — a 1y cache keeps slow-tunnel reloads
  // from re-downloading the 500 KB app bundle on every visit (the SW also
  // skips revalidation for these)
  app.use('/assets', express.static(path.join(dist, 'assets'), {
    maxAge: '365d',
    immutable: true,
  }))
  app.use(express.static(dist))
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(dist, 'index.html'))
  })
}

const server = app.listen(port, () => {
  console.log(`zreader server listening on http://localhost:${port}`)
  console.log(`data directory: ${dataDir}`)
})

function shutdown() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(1), 3000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)