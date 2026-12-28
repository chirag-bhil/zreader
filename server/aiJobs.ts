import { Router } from 'express'
import { getDb, type AiJobRow } from './db.ts'
import {
  extractCharacters,
  type ChapterCastReport,
  type ExtractionResult,
  type ExtractionScope,
} from './aiCharacters.ts'
import { loadConfigFor } from './ai.ts'
import { pacingFor, sleep } from './aiPacing.ts'

export type CharacterExtractionJobStatus = 'queued' | 'running' | 'completed' | 'failed'

export interface CharacterExtractionJob {
  id: string
  bookId: string
  status: CharacterExtractionJobStatus
  statusText: string
  /** the reader paused this job — the client must render the state from
   *  here, not guess it (keep-alive progress events used to clobber it) */
  paused: boolean
  done: number
  failed: number
  /** chapters this job set out to read; 0 until the first batch is planned */
  total: number
  /** 0-100 when the total is known, else null */
  percent: number | null
  /** the chapter most recently read */
  currentSection: number
  currentChapter: string | null
  /** characters this job has written */
  characters: number
  /** transient failures deferred instead of ending the job */
  retryCount: number
  /** next retry time, when the job is waiting on a provider */
  retryAt: number | null
  lastErrorKind: string | null
  throughSection: number
  result: ExtractionResult | null
  error: string | null
  createdAt: number
  updatedAt: number
}

export type CharacterJobEvent =
  | { type: 'snapshot'; job: CharacterExtractionJob }
  | { type: 'progress'; job: CharacterExtractionJob }
  | {
      type: 'characters'
      section: number
      chapter: string | null
      created: ChapterCastReport['created']
      updated: ChapterCastReport['updated']
    }
  | { type: 'pacing'; waitMs: number; reason: string; section: number | null }
  | { type: 'done'; job: CharacterExtractionJob }
  | { type: 'error'; job: CharacterExtractionJob; message: string }

interface RuntimeJob {
  job: CharacterExtractionJob
  currentSection: number
  allowSpoilers: boolean
  scope?: ExtractionScope
  /** the reader asked to stop — checked between chapters */
  cancelled: boolean
  /** the reader asked to pause — the loop waits here */
  paused: boolean
  /** interrupts a pacing sleep so a stop is immediate */
  abort: AbortController
  retryTimer?: ReturnType<typeof setTimeout>
  /** resolves a pause / stop wait */
  wake?: () => void
}

const runtime = new Map<string, RuntimeJob>()
const activeByBook = new Map<string, string>()
const JOB_RETENTION_MS = 30 * 60_000

/** Live listeners, one set per job. A dropped stream must never break the job,
 *  so every emit is isolated. */
const subscribers = new Map<string, Set<(event: CharacterJobEvent) => void>>()

export function subscribeToCharacterJob(id: string, fn: (event: CharacterJobEvent) => void): () => void {
  const set = subscribers.get(id) ?? new Set()
  set.add(fn)
  subscribers.set(id, set)
  return () => {
    set.delete(fn)
    if (!set.size) subscribers.delete(id)
  }
}

function emit(id: string, event: CharacterJobEvent): void {
  for (const fn of subscribers.get(id) ?? []) {
    try {
      fn(event)
    } catch { /* the reader's stream is gone; the job carries on */ }
  }
}

const percentOf = (job: CharacterExtractionJob): number | null =>
  job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : null

const publicJob = (job: CharacterExtractionJob): CharacterExtractionJob => ({
  ...job,
  percent: percentOf(job),
  result: job.result ? { ...job.result } : null,
})

const parseResult = (raw: string | null): ExtractionResult | null => {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as ExtractionResult
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

const hydrate = (row: AiJobRow): CharacterExtractionJob => ({
  id: row.id,
  bookId: row.book_id,
  status: row.status,
  statusText: row.status_text,
  paused: false,
  done: row.done,
  failed: row.failed,
  total: row.total_sections ?? 0,
  percent: null,
  currentSection: row.current_section,
  currentChapter: null,
  characters: row.created_count ?? 0,
  retryCount: row.retry_count ?? 0,
  retryAt: row.next_attempt_at ?? null,
  lastErrorKind: row.last_error_kind ?? null,
  throughSection: row.through_section,
  result: parseResult(row.result_json),
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const persist = (job: CharacterExtractionJob): void => {
  getDb().updateAiJob(job.id, {
    status: job.status,
    status_text: job.statusText,
    done: job.done,
    failed: job.failed,
    through_section: job.throughSection,
    total_sections: job.total,
    created_count: job.characters,
    retry_count: job.retryCount,
    next_attempt_at: job.retryAt,
    last_error_kind: job.lastErrorKind,
    result_json: job.result ? JSON.stringify(job.result) : null,
    error: job.error,
    updated_at: job.updatedAt,
  })
}

const touch = (job: CharacterExtractionJob, patch: Partial<CharacterExtractionJob>): void => {
  Object.assign(job, patch, { updatedAt: Date.now() })
  persist(job)
  emit(job.id, { type: 'progress', job: publicJob(job) })
}

const scheduleCleanup = (id: string): void => {
  const timer = setTimeout(() => {
    runtime.delete(id)
    subscribers.delete(id)
    getDb().deleteAiJob(id)
  }, JOB_RETENTION_MS)
  timer.unref?.()
}

const startRuntime = (row: AiJobRow, scope?: ExtractionScope): RuntimeJob => {
  const existing = runtime.get(row.id)
  if (existing) return existing
  const entry: RuntimeJob = {
    job: hydrate(row),
    currentSection: row.current_section,
    allowSpoilers: row.allow_spoilers === 1,
    scope,
    cancelled: false,
    paused: false,
    abort: new AbortController(),
  }
  runtime.set(row.id, entry)
  activeByBook.set(row.book_id, row.id)
  if (entry.job.status === 'queued' && entry.job.retryAt != null && entry.job.retryAt > Date.now()) {
    armRetry(entry, entry.job.retryAt - Date.now())
  } else {
    void runCharacterExtractionJob(entry)
  }
  return entry
}

const MAX_TRANSIENT_RETRIES = 8

const retryableDiagnostic = (code: string | undefined): boolean =>
  code === 'rate-limit' || code === 'network' || code === 'timeout' || code === 'provider' || code === 'invalid-response'

const retryDelay = (entry: RuntimeJob, retryAfterSeconds?: number | null): number => {
  if (retryAfterSeconds != null && Number.isFinite(retryAfterSeconds)) {
    return Math.max(5_000, Math.min(24 * 60 * 60_000, Math.ceil(retryAfterSeconds) * 1_000))
  }
  return Math.min(10 * 60_000, 10_000 * (2 ** Math.min(entry.job.retryCount, 6)))
}

function armRetry(entry: RuntimeJob, delayMs: number): void {
  if (entry.retryTimer) clearTimeout(entry.retryTimer)
  const at = Date.now() + Math.max(0, delayMs)
  entry.job.retryAt = at
  entry.job.status = 'queued'
  entry.job.statusText = `Waiting to retry in ${Math.ceil(Math.max(0, delayMs) / 1000)}s`
  entry.job.updatedAt = Date.now()
  persist(entry.job)
  emit(entry.job.id, { type: 'progress', job: publicJob(entry.job) })
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = undefined
    if (entry.cancelled || entry.paused) return
    void runCharacterExtractionJob(entry)
  }, Math.max(0, delayMs))
  entry.retryTimer.unref?.()
}

/** Waits out a pause, waking immediately when the reader resumes or stops. */
function waitWhilePaused(entry: RuntimeJob): Promise<void> {
  if (!entry.paused) return Promise.resolve()
  return new Promise(resolve => {
    entry.wake = resolve
    entry.abort.signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

async function runCharacterExtractionJob(entry: RuntimeJob): Promise<void> {
  const { job } = entry
  const cfg = loadConfigFor('characters')
  touch(job, { status: 'running', statusText: job.retryCount ? `Retrying character extraction (attempt ${job.retryCount + 1})…` : 'Extracting characters…', retryAt: null })
  let scheduledRetry = false
  try {
    for (;;) {
      if (entry.cancelled) {
        touch(job, {
          status: 'completed',
          statusText: `Stopped after ${job.done} chapter${job.done === 1 ? '' : 's'}`,
          retryAt: null,
        })
        emit(job.id, { type: 'done', job: publicJob(job) })
        return
      }
      await waitWhilePaused(entry)

      const result = await extractCharacters(job.bookId, entry.currentSection, entry.allowSpoilers, {
        scope: entry.scope,
        onChapter: report => {
          job.characters += report.created.length
          job.currentSection = report.section
          job.currentChapter = report.chapter
          emit(job.id, {
            type: 'characters',
            section: report.section,
            chapter: report.chapter,
            created: report.created,
            updated: report.updated,
          })
        },
        onWait: (waitMs, reason) => emit(job.id, { type: 'pacing', waitMs, reason, section: entry.currentSection }),
      })

      if (job.total === 0 && result.totalSections > 0) job.total = result.totalSections
      job.done += result.extractedSections
      const diagnostic = result.diagnostic
      const transient = diagnostic != null && retryableDiagnostic(diagnostic.code)
      const willRetry = transient && job.retryCount < MAX_TRANSIENT_RETRIES
      job.failed += willRetry ? 0 : result.failedSections
      if (!transient) {
        job.error = null
        job.lastErrorKind = null
      }
      job.throughSection = Math.max(job.throughSection, result.throughSection)
      job.result = { ...result }
      const percent = percentOf(job)
      touch(job, {
        statusText: `Extracting… ${job.done}${job.total ? ` of ${job.total}` : ''} chapter${job.done === 1 ? '' : 's'}${percent != null ? ` (${percent}%)` : ''}${job.failed ? `, ${job.failed} failed` : ''}`,
      })

      if (transient) {
        if (job.retryCount < MAX_TRANSIENT_RETRIES) {
          job.retryCount++
          job.lastErrorKind = diagnostic.code
          job.error = diagnostic.message
          scheduledRetry = true
          armRetry(entry, retryDelay(entry, diagnostic.retryAfterSeconds))
          return
        }
      }
      if (result.quotaExhausted || result.diagnostic || result.error || result.extractedSections === 0) {
        const failed = !!result.quotaExhausted || !!result.diagnostic || !!result.error
        touch(job, {
          status: failed ? 'failed' : 'completed',
          statusText: result.diagnostic?.title ?? (result.quotaExhausted ? 'AI quota or credits exhausted' : result.error ?? 'Character extraction complete'),
          error: result.error ?? result.diagnostic?.message ?? null,
          retryAt: null,
          lastErrorKind: result.diagnostic?.code ?? null,
        })
        emit(job.id, failed
          ? { type: 'error', job: publicJob(job), message: job.error ?? 'extraction failed' }
          : { type: 'done', job: publicJob(job) })
        return
      }
      // a section-scoped pass read the one chapter the reader is on — there is
      // no catch-up loop to keep running
      if (result.scope === 'section') {
        touch(job, {
          status: 'completed',
          statusText: 'Found characters in the current chapter',
          error: null,
          retryAt: null,
          lastErrorKind: null,
        })
        emit(job.id, { type: 'done', job: publicJob(job) })
        return
      }

      // space the requests out: a walk is the one place the app hammers a
      // provider, and free tiers meter per minute rather than per second
      const { waitMs, reason } = pacingFor(cfg, cfg.pacing)
      if (waitMs > 0) {
        touch(job, { statusText: `Waiting ${Math.ceil(waitMs / 1000)}s — ${reason ?? 'provider limits'}` })
        emit(job.id, { type: 'pacing', waitMs, reason: reason ?? 'provider limits', section: null })
        try {
          await sleep(waitMs, entry.abort.signal)
        } catch {
          continue // stopped or resumed mid-pause; the loop re-checks both
        }
      }
    }
  } catch (err) {
    if (entry.cancelled) {
      touch(job, { status: 'completed', statusText: `Stopped after ${job.done} chapter${job.done === 1 ? '' : 's'}` })
      emit(job.id, { type: 'done', job: publicJob(job) })
    } else {
      touch(job, {
        status: 'failed',
        statusText: 'Character extraction failed',
        error: err instanceof Error ? err.message : String(err),
        retryAt: null,
      })
      emit(job.id, { type: 'error', job: publicJob(job), message: job.error ?? 'extraction failed' })
    }
  } finally {
    if (!scheduledRetry) {
      if (entry.retryTimer) clearTimeout(entry.retryTimer)
      if (activeByBook.get(job.bookId) === job.id) activeByBook.delete(job.bookId)
      scheduleCleanup(job.id)
    }
  }
}

export function resumeCharacterExtractionJobs(): void {
  for (const row of getDb().listResumableAiJobs()) startRuntime(row)
}

export function startCharacterExtractionJob(
  bookId: string,
  currentSection: number,
  allowSpoilers: boolean,
  scope?: ExtractionScope,
): CharacterExtractionJob {
  const activeRow = getDb().getActiveAiJob(bookId)
  if (activeRow) return publicJob(startRuntime(activeRow).job)
  const now = Date.now()
  const row: AiJobRow = {
    id: crypto.randomUUID(),
    book_id: bookId,
    kind: 'character-extraction',
    status: 'queued',
    status_text: 'Queued for background extraction',
    current_section: Math.max(0, Math.floor(currentSection)),
    allow_spoilers: allowSpoilers ? 1 : 0,
    done: 0,
    failed: 0,
    through_section: -1,
    total_sections: 0,
    created_count: 0,
    retry_count: 0,
    next_attempt_at: null,
    last_error_kind: null,
    result_json: null,
    error: null,
    created_at: now,
    updated_at: now,
  }
  getDb().createAiJob(row)
  return publicJob(startRuntime(row, scope).job)
}

export function getCharacterExtractionJob(id: string): CharacterExtractionJob | null {
  const active = runtime.get(id)
  if (active) return publicJob(active.job)
  const row = getDb().getAiJob(id)
  return row ? publicJob(hydrate(row)) : null
}

/** Pause keeps the job alive and resumable; stop ends it cleanly with the
 *  chapters it already extracted kept. */
export function controlCharacterExtractionJob(
  id: string,
  action: 'pause' | 'resume' | 'stop',
): CharacterExtractionJob | null {
  const entry = runtime.get(id)
  if (!entry) {
    // a job that is not running here (finished, or another process) can still
    // be reported, it just cannot be steered
    const row = getDb().getAiJob(id)
    return row ? publicJob(hydrate(row)) : null
  }
  if (action === 'stop') {
    entry.cancelled = true
    entry.paused = false
    entry.abort.abort()
    entry.wake?.()
    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer)
      entry.retryTimer = undefined
    }
    if (entry.job.status === 'queued') {
      touch(entry.job, {
        status: 'completed',
        statusText: `Stopped after ${entry.job.done} chapter${entry.job.done === 1 ? '' : 's'}`,
        retryAt: null,
      })
      emit(id, { type: 'done', job: publicJob(entry.job) })
      if (activeByBook.get(entry.job.bookId) === id) activeByBook.delete(entry.job.bookId)
      scheduleCleanup(id)
      return publicJob(entry.job)
    }
  } else {
    entry.paused = action === 'pause'
    entry.job.paused = entry.paused
    if (entry.paused && entry.retryTimer) {
      clearTimeout(entry.retryTimer)
      entry.retryTimer = undefined
    }
    if (!entry.paused) {
      entry.wake?.()
      entry.wake = undefined
      if (entry.job.status === 'queued' && !entry.retryTimer) {
        armRetry(entry, Math.max(0, (entry.job.retryAt ?? Date.now()) - Date.now()))
      }
    }
  }
  entry.job.statusText = action === 'pause'
    ? 'Paused — resume whenever you like'
    : action === 'stop'
      ? 'Stopping…'
      : `Extracting… ${entry.job.done} chapter${entry.job.done === 1 ? '' : 's'} done`
  entry.job.updatedAt = Date.now()
  persist(entry.job)
  emit(id, { type: 'progress', job: publicJob(entry.job) })
  return publicJob(entry.job)
}

export function characterJobsRouter(): Router {
  resumeCharacterExtractionJobs()
  const router = Router()
  router.post('/ai/characters/:bookId/extract/background', (req, res) => {
    const bookId = String(req.params.bookId ?? '')
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    const currentSection = Number.isFinite(Number(req.body?.currentSection))
      ? Math.max(0, Math.floor(Number(req.body.currentSection)))
      : 0
    const allowSpoilers = req.body?.allowSpoilers === true
    const scope: ExtractionScope | undefined = req.body?.scope === 'walk' || req.body?.scope === 'section'
      ? req.body.scope
      : undefined
    res.status(202).json({ job: startCharacterExtractionJob(bookId, currentSection, allowSpoilers, scope) })
  })
  router.get('/ai/character-jobs/:jobId', (req, res) => {
    const job = getCharacterExtractionJob(String(req.params.jobId ?? ''))
    if (!job) return res.status(404).json({ error: 'job not found' })
    res.json({ job })
  })

  /** Live progress as NDJSON. Polling (:jobId) stays the fallback for a stream
   *  that drops, an offline PWA, or an older client. */
  router.get('/ai/character-jobs/:jobId/stream', (req, res) => {
    const jobId = String(req.params.jobId ?? '')
    const job = getCharacterExtractionJob(jobId)
    if (!job) return res.status(404).json({ error: 'job not found' })
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    const send = (event: CharacterJobEvent): void => {
      if (res.writableEnded) return
      try {
        res.write(JSON.stringify(event) + '\n')
      } catch { /* socket gone */ }
    }
    // a late subscriber still gets a consistent starting point
    send({ type: 'snapshot', job })
    if (job.status === 'completed' || job.status === 'failed') {
      res.end()
      return
    }
    const unsubscribe = subscribeToCharacterJob(jobId, event => {
      send(event)
      if (event.type === 'done' || event.type === 'error') {
        try { res.end() } catch { /* already closed */ }
      }
    })
    // proxies and mobile networks drop a silent connection; a blank line keeps
    // it warm (the client skips empty lines)
    const keepAlive = setInterval(() => { if (!res.writableEnded) send({ type: 'progress', job: publicJob(runtime.get(jobId)?.job ?? job) }) }, 15_000)
    const cleanup = (): void => {
      clearInterval(keepAlive)
      unsubscribe()
    }
    req.once('close', cleanup)
    res.once('close', cleanup)
  })

  router.post('/ai/character-jobs/:jobId/control', (req, res) => {
    const action = req.body?.action
    if (action !== 'pause' && action !== 'resume' && action !== 'stop') {
      return res.status(400).json({ error: 'action must be pause, resume or stop' })
    }
    const job = controlCharacterExtractionJob(String(req.params.jobId ?? ''), action)
    if (!job) return res.status(404).json({ error: 'job not found' })
    res.json({ job })
  })
  return router
}
