import type { Annotation, AnnotationInput, Book, BookNote, BookPatch, Bookmark, Collection, MetadataCandidate, Tag, UploadedFont, ProofreadRule } from './types'
import { apiUrl } from './lib/base'
import { queueOfflineMutation } from './lib/offline'
import { authToken, setAuthToken } from './lib/auth'

// no request may hang forever: generous default (AI calls run up to 90s
// server-side), override for special cases
const REQUEST_TIMEOUT_MS = 120_000

// optional shared access token (self-hosted deployments behind
// ZREADER_TOKEN): the app fires several API calls at startup and a 401 on
// each would stack one prompt per request — single-flight so only ONE
// prompt shows. The answered promise stays armed for a grace window:
// requests already in flight when the token was entered can still 401 a
// moment later, and reuse the answer instead of stacking a second prompt.
let tokenPrompt: Promise<string | null> | null = null
function askForToken(prefill: string): Promise<string | null> {
  if (!tokenPrompt) {
    tokenPrompt = new Promise<string | null>(resolve => {
      const entered = window.prompt('This zreader server is protected. Enter the access token:', prefill)
      resolve(entered)
    })
    setTimeout(() => { tokenPrompt = null }, 5000)
  }
  return tokenPrompt
}

/** Authenticated raw fetch for blob/stream downloads that need the Response
 *  body rather than parsed JSON — `request` is JSON-only. Exported so backup,
 *  notebook/notes export and the music stream don't silently 401 (or drop the
 *  token) the way a bare `fetch` does behind ZREADER_TOKEN. */
export async function authedFetch(url: string, init?: RequestInit): Promise<Response> {
  return authenticatedFetch(url, init ?? {})
}

async function authenticatedFetch(url: string, init: RequestInit, retried401 = false): Promise<Response> {
  const token = authToken()
  const headers = new Headers(init.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const res = await fetch(apiUrl(url), { ...init, headers })
  if (res.status !== 401) return res

  const entered = await askForToken(token ?? '')
  if (entered !== null && entered.trim() && entered.trim() !== token) {
    setAuthToken(entered.trim())
    return authenticatedFetch(url, init)
  }
  // A request that began before the token was stored can return a stale 401
  // after the prompt was already answered. Retry once with the stored token.
  if (token && !retried401) return authenticatedFetch(url, init, true)
  if (retried401) {
    tokenPrompt = null
    const again = await askForToken(token ?? '')
    if (again !== null && again.trim() && again.trim() !== token) {
      setAuthToken(again.trim())
      return authenticatedFetch(url, init)
    }
  }
  return res
}

/** A failure where the server actually answered and refused (or answered with
 *  something that is not the API). Callers that retry must tell this apart
 *  from a transport failure: replaying a request the server rejects can never
 *  succeed, while a network failure is exactly what the offline queue is for. */
export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const full = apiUrl(url)
  const withTimeout = init?.signal
    ? init
    : { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
  const res = await authenticatedFetch(url, withTimeout)
  const ct = res.headers.get('content-type') ?? ''
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new ApiError(res.status, `${res.status} ${res.statusText}: ${body}`)
  }
  if (ct.includes('text/html')) {
    throw new ApiError(
      res.status,
      `Got an HTML page from ${full} instead of the API — the server address is probably wrong`,
    )
  }
  return res.json() as Promise<T>
}

export async function listBooks(): Promise<Book[]> {
  // a library list must never hang the UI on the default 120s timeout —
  // fail fast so useBooks' retry loop takes over
  return request<Book[]>('/api/books', { signal: AbortSignal.timeout(12_000) })
}

export async function uploadBook(body: FormData): Promise<Book> {
  return request<Book>('/api/books', { method: 'POST', body })
}

export interface DuplicateMatch {
  id: string
  title: string
  author: string
}

/** Server-side duplicate check for the upload modal: the file is hashed
 *  there (crypto.subtle does not exist on plain-HTTP LAN origins) and the
 *  matching book, if any, comes back so the reader can decide. */
export async function checkDuplicateBook(file: File): Promise<DuplicateMatch | null> {
  const form = new FormData()
  form.append('file', file)
  const result = await request<{ duplicate: boolean; book: DuplicateMatch | null }>(
    '/api/books/duplicate-check', { method: 'POST', body: form })
  return result.duplicate ? result.book : null
}

/** Start the measured reading pace over from the book's current position. */
export async function resetReadingPace(bookId: string): Promise<void> {
  await request(`/api/books/${bookId}/pace-reset`, { method: 'POST' })
}

/* ---------- Readest export import ---------- */

export interface ReadestImportReport {
  imported: number
  skipped: { title: string; reason: string; candidates?: string[] }[]
  annotations: number
  bookmarks: number
  tags: number
  progress: number
  zipBookFileCount: number
}

export async function importReadestBackup(file: File): Promise<ReadestImportReport> {
  const fd = new FormData()
  fd.append('file', file)
  return request<ReadestImportReport>('/api/import/readest-backup', { method: 'POST', body: fd })
}

export async function importReadestAnnotations(bookId: string, file: File): Promise<ReadestImportReport> {
  const fd = new FormData()
  fd.append('file', file)
  return request<ReadestImportReport>(`/api/import/readest-annotations/${bookId}`, { method: 'POST', body: fd })
}

export async function importFromUrl(url: string): Promise<Book> {
  return request<Book>('/api/import/url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  })
}

/* ---------- OPDS catalog ---------- */

export interface OpdsEntry {
  id: string
  title: string
  author: string
  url: string
}

export async function fetchOpds(url: string): Promise<{ title: string; entries: OpdsEntry[] }> {
  return request('/api/opds/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  })
}

export async function importOpds(entry: OpdsEntry, contentType?: string): Promise<Book> {
  return request<Book>('/api/opds/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: entry.url, title: entry.title, author: entry.author, contentType }),
  })
}

/* ---------- backup & restore ---------- */

export async function downloadBackup(): Promise<Blob> {
  const res = await authedFetch(apiUrl('/api/backup'))
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`${res.status} ${res.statusText}: ${body}`)
  }
  return res.blob()
}

export async function restoreBackup(file: File): Promise<{ books: number; files: number; covers: number; fonts: number }> {
  const form = new FormData()
  form.append('file', file)
  return request('/api/backup/restore', { method: 'POST', body: form })
}

/* ---------- stats / streaks ---------- */

export interface ReadingDayStats {
  day: string
  seconds: number
  /** that day's time per book, largest first */
  books: { bookId: string; seconds: number }[]
}

export interface ReadingStats {
  totalSeconds: number
  todaySeconds: number
  streakDays: number
  bestStreak: number
  activeDays: number
  last7: { day: string; seconds: number }[]
  /** last 30 calendar days, including empty ones, for the chart + day view */
  last30: ReadingDayStats[]
  bestDay: { day: string; seconds: number } | null
  perBook: { bookId: string; seconds: number }[]
}

export async function getStats(timezoneOffsetMinutes = new Date().getTimezoneOffset()): Promise<ReadingStats> {
  const offset = Number.isFinite(timezoneOffsetMinutes) ? Math.max(-840, Math.min(840, Math.round(timezoneOffsetMinutes))) : 0
  return request<ReadingStats>(`/api/stats?tzOffsetMinutes=${offset}`)
}

export async function heartbeatReading(
  bookId: string,
  seconds: number,
  fraction?: number | null,
  pageTotal?: number | null,
): Promise<{ secondsPerBook: number | null }> {
  return request<{ secondsPerBook: number | null }>('/api/stats/heartbeat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bookId,
      seconds,
      day: localDayKey(),
      ...(typeof fraction === 'number' && Number.isFinite(fraction) ? { fraction } : {}),
      ...(typeof pageTotal === 'number' && Number.isFinite(pageTotal) && pageTotal > 0
        ? { pageTotal }
        : {}),
    }),
  })
}

function localDayKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/* ---------- export + enrichment ---------- */

export async function exportBookNotebook(bookId: string, format: 'json' | 'csv' | 'md'): Promise<void> {
  const res = await authedFetch(apiUrl(`/api/books/${bookId}/export?format=${format}`))
  if (!res.ok) throw new Error(`Export failed: ${res.status}`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const cd = res.headers.get('content-disposition') ?? ''
  const name = (cd.match(/filename="?([^"]+)"?/) ?? [null, `export.${format}`])[1]
  a.href = url
  a.download = name ?? `export.${format}`
  a.click()
  URL.revokeObjectURL(url)
}

export async function enrichBookMetadata(bookId: string): Promise<Book> {
  return request<Book>(`/api/books/${bookId}/enrich`, { method: 'POST' })
}

export async function searchBookMetadata(bookId: string, query?: string): Promise<MetadataCandidate[]> {
  const suffix = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''
  return request<MetadataCandidate[]>(`/api/books/${bookId}/enrich/search${suffix}`)
}

export async function applyBookMetadata(bookId: string, candidate: MetadataCandidate): Promise<Book> {
  return request<Book>(`/api/books/${bookId}/enrich/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ candidate }),
  })
}

/* ---------- per-book reading settings ---------- */

export async function getBookSettings(bookId: string): Promise<Record<string, unknown>> {
  const data = await request<{ settings: Record<string, unknown> }>(`/api/books/${bookId}/settings`)
  return data.settings
}

export async function saveBookSettings(bookId: string, settings: Record<string, unknown>): Promise<void> {
  await request(`/api/books/${bookId}/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings }),
  })
}

export async function clearBookSettings(bookId: string): Promise<void> {
  await request(`/api/books/${bookId}/settings`, { method: 'DELETE' })
}

/* ---------- WebDAV import ---------- */

export interface WebdavFile {
  href: string
  name: string
  size: number
}

export async function listWebdav(url: string, username: string, password: string): Promise<WebdavFile[]> {
  const data = await request<{ files: WebdavFile[] }>('/api/webdav/list', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, username, password }),
  })
  return data.files
}

export async function importWebdav(file: WebdavFile, username: string, password: string): Promise<Book> {
  return request<Book>('/api/webdav/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: file.href, username, password }),
  })
}

export async function saveProgress(
  id: string,
  cfi: string | null,
  fraction: number | null,
): Promise<void> {
  try {
    await request('/api/books/' + id + '/progress', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cfi, fraction }),
    })
  } catch (err) {
    if (err instanceof ApiError) {
      // the server answered and refused — replaying can never succeed, and
      // queuing it would pin a permanent "N syncing" badge on the library
      console.warn('Progress save rejected by the server', err)
      return
    }
    // offline: park the progress in the sync queue — flushed on reconnect
    // (only the latest per book is kept)
    console.warn('Progress save deferred (offline?)', err)
    void queueOfflineMutation('progress', id, { cfi, fraction })
  }
}

export interface BookProgress {
  cfi: string | null
  fraction: number | null
  updated_at: number | null
  /** server-derived seconds to read the whole book at the reader's own pace
   *  (null while there is too little history to extrapolate) */
  secondsPerBook?: number | null
}

// fresh progress read on reader open (multi-device sync)
export async function getBookProgress(id: string): Promise<BookProgress> {
  return request<BookProgress>('/api/books/' + id + '/progress')
}

export interface CompletionInfo {
  /** false when the book was completed before — the moment shows only once */
  firstCompletion: boolean
  completedAt: number | null
  totalSeconds: number
  activeDays: number
  highlights: number
  nextInSeries: {
    id: string
    title: string
    author: string | null
    seriesIndex: number | null
    coverUrl: string | null
    progressFraction: number | null
  } | null
}

/** The finish line: records the one-time completion (idempotent) and returns
 *  everything the completion moment shows. Recording never changes the book's
 *  status and never restricts it — re-reading is always allowed. */
export async function completeBook(id: string): Promise<CompletionInfo> {
  return request<CompletionInfo>('/api/books/' + id + '/complete', { method: 'POST' })
}

export async function deleteBook(id: string): Promise<void> {
  await request('/api/books/' + id, { method: 'DELETE' })
}

export async function getBook(id: string): Promise<Book> {
  return request<Book>('/api/books/' + id)
}

export async function updateBook(id: string, patch: BookPatch): Promise<Book> {
  return request<Book>('/api/books/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function refreshBookCover(id: string, coverId?: number): Promise<Book> {
  return request<Book>('/api/books/' + id + '/cover-refresh', {
    method: 'POST',
    ...(coverId != null
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ coverId }) }
      : {}),
  })
}

export interface CoverCandidate {
  coverId: number
  title: string
  author: string
  year: number | null
}

export async function searchBookCovers(id: string): Promise<{ candidates: CoverCandidate[]; hasOriginal: boolean }> {
  return request<{ candidates: CoverCandidate[]; hasOriginal: boolean }>(
    '/api/books/' + id + '/cover-search',
  )
}

export async function restoreBookCover(id: string): Promise<Book> {
  return request<Book>('/api/books/' + id + '/cover-restore', { method: 'POST' })
}

export async function listCollections(): Promise<Collection[]> {
  return request<Collection[]>('/api/collections')
}

export async function createCollection(name: string): Promise<Collection> {
  return request<Collection>('/api/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function renameCollection(id: string, name: string): Promise<Collection> {
  return request<Collection>('/api/collections/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function deleteCollection(id: string): Promise<void> {
  await request('/api/collections/' + id, { method: 'DELETE' })
}

export async function setCollectionBooks(id: string, bookIds: string[]): Promise<void> {
  await request('/api/collections/' + id + '/books', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookIds }),
  })
}

export async function addCollectionBook(id: string, bookId: string): Promise<void> {
  await request(`/api/collections/${id}/books/${encodeURIComponent(bookId)}`, { method: 'POST' })
}

export async function removeCollectionBook(id: string, bookId: string): Promise<void> {
  await request(`/api/collections/${id}/books/${encodeURIComponent(bookId)}`, { method: 'DELETE' })
}

export async function listTags(): Promise<Tag[]> {
  return request<Tag[]>('/api/tags')
}

export async function createTag(name: string): Promise<Tag> {
  return request<Tag>('/api/tags', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export async function deleteTag(id: string): Promise<void> {
  await request('/api/tags/' + id, { method: 'DELETE' })
}

export async function setTagBooks(id: string, bookIds: string[]): Promise<void> {
  await request('/api/tags/' + id + '/books', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bookIds }),
  })
}

export async function addTagBook(id: string, bookId: string): Promise<void> {
  await request(`/api/tags/${id}/books/${encodeURIComponent(bookId)}`, { method: 'POST' })
}

export async function removeTagBook(id: string, bookId: string): Promise<void> {
  await request(`/api/tags/${id}/books/${encodeURIComponent(bookId)}`, { method: 'DELETE' })
}

export async function listFonts(): Promise<UploadedFont[]> {
  return request<UploadedFont[]>('/api/fonts')
}

export async function uploadFont(file: File): Promise<UploadedFont> {
  const form = new FormData()
  form.append('file', file)
  return request<UploadedFont>('/api/fonts', { method: 'POST', body: form })
}

export async function deleteFont(id: string): Promise<void> {
  await request('/api/fonts/' + id, { method: 'DELETE' })
}

export interface TTSVoice {
  id: string
  locale: string
  gender: string
  name: string
}

export interface TTSBoundary {
  offset: number
  duration: number
  text: string
}

export async function listTTSVoices(): Promise<TTSVoice[]> {
  return request<TTSVoice[]>('/api/tts/voices')
}

export async function synthesizeTTS(
  text: string,
  voice: string,
  lang: string,
  rate: number,
  signal?: AbortSignal,
): Promise<{ audio: string; mime: string; boundaries: TTSBoundary[] }> {
  return request('/api/tts/synthesize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, lang, rate }),
    signal,
  })
}

export interface DictEntry {
  pos: string
  definitions: { text: string; example: string | null }[]
}

export async function lookupWord(
  lang: string,
  word: string,
): Promise<{ word: string; lang: string; entries: DictEntry[] }> {
  return request(`/api/dict/${encodeURIComponent(lang)}/${encodeURIComponent(word)}`)
}

export async function translateText(
  text: string,
  from: string,
  to: string,
): Promise<{ text: string; from: string; to: string; translated: string }> {
  const qs = new URLSearchParams({ text, from, to })
  return request(`/api/translate?${qs.toString()}`)
}

export interface AiPreset {
  id: string
  label: string
  type: string
  baseUrl: string
  model: string
}

export interface AiPrompt {
  id: string
  kind: string
  name: string
  template: string
  created_at: number
}

export type AiToolSupport = 'native' | 'emulated' | 'none'

export interface AiModelCapabilityOverride {
  toolSupport?: AiToolSupport
  context?: number
  maxOutput?: number
  /** bound the model's thinking budget on (true) or off (false) */
  reasoning?: boolean
}

export type AiModelCapabilityOverrides = Record<string, AiModelCapabilityOverride>

export interface AiConfig {
  provider: string
  baseUrl: string
  model: string
  hasKey: boolean
  keyHint: string | null
  promptId: string
  promptCustom: string
  translatePromptId: string
  translatePromptCustom: string
  chatPromptCustom: string
  summaryPromptCustom: string
  webSearch: 'off' | 'on'
  taskModels?: Partial<Record<AiTaskKind, string>>
  capabilityOverrides?: AiModelCapabilityOverrides
  /** how requests are spaced out; the server fills the default when absent */
  pacing?: { mode: 'auto' | 'off'; delayMs?: number }
  presets: {
    providers: AiPreset[]
    baseUrls: { label: string; url: string; preset?: string }[]
    prompts: { id: string; label: string }[]
    translatePrompts: { id: string; label: string }[]
  }
  savedPrompts: {
    lookup: AiPrompt[]
    translate: AiPrompt[]
  }
}

export async function getAiConfig(): Promise<AiConfig> {
  return request<AiConfig>('/api/ai/config')
}

/* ---------- AI health + call diagnostics ---------- */

export interface AiCallRecord {
  at: number
  /** which feature made the call: chat, lookup, characters, mood, … */
  kind: string
  provider: string
  model: string
  latencyMs: number
  ok: boolean
  errorKind?: string
  message?: string
  detail?: string | null
  retryAfterSeconds?: number | null
}

export interface AiHealth {
  configured: {
    key: boolean
    keyHint: string | null
    baseUrl: string | null
    model: string | null
    provider: string
  }
  /** providers the app has been asked to wait for, with the time remaining */
  cooldowns: { key: string; provider: string; model: string; waitMs: number }[]
  lastSuccessAt: number | null
  lastError: {
    at: number
    kind: string
    message: string
    detail: string | null
    retryAfterSeconds: number | null
    provider: string
    model: string
  } | null
  summary: { total: number; failed: number; lastAt: number | null }
  /** newest last; in-memory on the server, so it resets when it restarts */
  calls: AiCallRecord[]
  /** what the provider refused — the app stops sending these and says so */
  refusals?: { provider: string; model: string; baseUrl: string; params: string[] }[]
  /** what the AI has cost so far — tokens only where a provider reported them */
  usage?: {
    requests: number
    reportedCalls: number
    promptTokens: number
    completionTokens: number
    totalTokens: number
    /** null when no provider reported a cost — "unknown" is not "$0" */
    costUsd: number | null
    books: { book_id: string; requests: number; total_tokens: number }[]
  }
}

export async function getAiHealth(): Promise<AiHealth> {
  return request<AiHealth>('/api/ai/health', { signal: AbortSignal.timeout(12_000) })
}

export async function clearAiDiagnostics(): Promise<void> {
  await request('/api/ai/diagnostics/clear', { method: 'POST' })
}

export async function listAiPrompts(kind: 'lookup' | 'translate'): Promise<AiPrompt[]> {
  return request<{ prompts: AiPrompt[] }>(`/api/ai/prompts?kind=${kind}`).then(r => r.prompts)
}

export async function createAiPrompt(kind: 'lookup' | 'translate', name: string, template: string): Promise<AiPrompt> {
  return request<{ prompt: AiPrompt }>('/api/ai/prompts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, name, template }),
  }).then(r => r.prompt)
}

export async function updateAiPrompt(id: string, patch: { name?: string; template?: string }): Promise<AiPrompt> {
  return request<{ prompt: AiPrompt }>(`/api/ai/prompts/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }).then(r => r.prompt)
}

export async function deleteAiPrompt(id: string): Promise<void> {
  await request(`/api/ai/prompts/${id}`, { method: 'DELETE' })
}

export type AiTaskKind = 'chat' | 'summary' | 'lookup' | 'translate' | 'characters' | 'dialogue' | 'mood'

export async function saveAiConfig(patch: {
  provider?: string
  baseUrl?: string
  model?: string
  apiKey?: string
  clearKey?: boolean
  promptId?: string
  promptCustom?: string
  translatePromptId?: string
  translatePromptCustom?: string
  chatPromptCustom?: string
  summaryPromptCustom?: string
  webSearch?: 'off' | 'on'
  taskModels?: Partial<Record<AiTaskKind, string | null>>
  capabilityOverrides?: Record<string, {
    toolSupport?: AiToolSupport | null
    context?: number | null
    maxOutput?: number | null
    reasoning?: boolean | null
  } | null>
}): Promise<{
  provider: string
  baseUrl: string
  model: string
  hasKey: boolean
  keyHint: string | null
  taskModels?: Partial<Record<AiTaskKind, string>>
  capabilityOverrides?: AiModelCapabilityOverrides
}> {
  return request('/api/ai/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function aiTranslate(
  text: string,
  from: string,
  to: string,
  /** the book the selection came from — lets the server cache the answer */
  bookId?: string,
): Promise<{ text: string; from: string; to: string; translated: string; notice?: string }> {
  return request('/api/ai/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, from, to, book_id: bookId }),
  })
}

export interface AiLookupResult {
  word?: string
  meaning?: string
  part_of_speech?: string
  context_explanation?: string
  other_meanings?: string[]
  synonyms?: string[]
  example?: string
  /** what the model left out, in the reader's words */
  notice?: string
  /** where this word appears in the book */
  citation?: { chapter: string; sectionIndex: number }
  /** how many of the book's own passages were used */
  passageCount?: number
}

export interface AiSummary {
  scope: 'chapter' | 'book' | 'position'
  chapter: string | null
  summary: string
  keyPoints: string[]
  characters: string[]
  themes: string[]
  coverage: 'complete' | 'sampled'
  sourceChars: number
  /** which sections the summary covers (1-based) */
  sectionsUsed?: number[]
  /** how many sections the book has */
  totalSections?: number
  /** what the app had to leave out, in the reader's words */
  notice?: string
}

export async function summarizeBook(
  bookId: string,
  input: {
    scope: 'chapter' | 'book' | 'position'
    chapter?: string
    /** the reader's position — the server decides what text may be sent */
    currentSection: number
    sectionFraction?: number
    allowSpoilers: boolean
    /** the reader's own text; only used when the book is not indexed */
    text?: string
    coverage?: 'complete' | 'sampled'
    sourceChars?: number
  },
  options: { signal?: AbortSignal } = {},
): Promise<AiSummary> {
  return request<AiSummary>('/api/ai/summarize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_id: bookId, ...input }),
    signal: options.signal,
  })
}


export async function aiLookup(
  text: string,
  paragraph: string,
  lang: string,
  options: { bookId?: string; currentSection?: number; allowSpoilers?: boolean } = {},
): Promise<AiLookupResult> {
  return request('/api/ai/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      paragraph,
      lang,
      book_id: options.bookId,
      currentSection: options.currentSection ?? 0,
      allowSpoilers: options.allowSpoilers === true,
    }),
  })
}

export async function aiTest(): Promise<{ ok: boolean; message: string; models?: string[] }> {
  return request('/api/ai/test', { method: 'POST' })
}

export interface AiChat {
  id: string
  book_id: string
  title: string
  created_at: number
  updated_at: number
  preview: string | null
  count: number
}

export interface AiChatMessage {
  id: string
  chat_id: string
  role: 'user' | 'assistant'
  content: string
  context: string | null
  created_at: number
}

export interface AiChatContext {
  version: 1
  bookId: string
  source: 'selection' | 'reader' | 'manual'
  chapter?: string
  selection?: string
  paragraph?: string
  visibleText?: string
  sectionIndex?: number
  totalSections?: number
  progressFraction?: number
  sectionFraction?: number
}

export async function listAiChats(bookId: string): Promise<{ chats: AiChat[] }> {
  return request('/api/ai/chats?book_id=' + encodeURIComponent(bookId))
}

export async function createAiChat(bookId: string): Promise<{ chat: AiChat }> {
  return request('/api/ai/chats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book_id: bookId }),
  })
}

export async function renameAiChat(id: string, title: string): Promise<{ chat: AiChat }> {
  return request('/api/ai/chats/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  })
}

export async function deleteAiChat(id: string): Promise<{ ok: boolean }> {
  return request('/api/ai/chats/' + encodeURIComponent(id), { method: 'DELETE' })
}

export async function listAiChatMessages(chatId: string): Promise<{ messages: AiChatMessage[] }> {
  return request('/api/ai/chats/' + encodeURIComponent(chatId) + '/messages')
}

export type AiChatStreamEvent =
  | { type: 'status' | 'tool'; label: string }
  | {
      /** live answer text, streamed as the model writes it. An empty `text`
       *  with `reset` means a retry discarded what was shown so far. */
      type: 'delta'
      text: string
      reset?: boolean
    }
  | {
      /** the app took a different path than configured — the reader deserves
       *  to know (queued for a rate limit, retried, tools off, fallback wire) */
      type: 'notice'
      label: string
      notice: string
    }
  | { type: 'done'; user: AiChatMessage; assistant: AiChatMessage; title?: string; toolEvents: string[]; indexed: boolean }
  | {
      type: 'error'
      error: string
      message: string
      /** the server's structured report, when the failure came from a provider */
      kind?: string
      detail?: string | null
      retryable?: boolean
      retryAfterSeconds?: number | null
      provider?: string | null
      model?: string | null
      httpStatus?: number | null
    }

/** send a chat message and stream the assistant's progress as NDJSON events
 *  (tool activity, then the final persisted answer). onEvent gets every
 *  line; the promise resolves with the done event. */
export async function sendAiChat(
  chatId: string,
  text: string,
  context: AiChatContext | undefined,
  options: { allowSpoilers?: boolean; signal?: AbortSignal; onEvent?: (e: AiChatStreamEvent) => void } = {},
): Promise<Extract<AiChatStreamEvent, { type: 'done' }>> {
  // the server's own deadline is 110s — a client ceiling slightly above it
  // turns a half-open proxy connection into an error instead of an infinite
  // spinner (the stream fetch deliberately bypasses the default timeout)
  const ceiling = new AbortController()
  const ceilingTimer = window.setTimeout(() => ceiling.abort(), 150_000)
  const signal = options.signal
    ? (typeof AbortSignal.any === 'function' ? AbortSignal.any([options.signal, ceiling.signal]) : options.signal)
    : ceiling.signal
  try {
    return await readChatStream(chatId, text, context, options, signal)
  } finally {
    window.clearTimeout(ceilingTimer)
  }
}

async function readChatStream(
  chatId: string,
  text: string,
  context: AiChatContext | undefined,
  options: { allowSpoilers?: boolean; signal?: AbortSignal; onEvent?: (e: AiChatStreamEvent) => void },
  signal: AbortSignal | undefined,
): Promise<Extract<AiChatStreamEvent, { type: 'done' }>> {
  const res = await authenticatedFetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, context, allowSpoilers: options.allowSpoilers === true }),
    signal,
  })
  if (!res.ok || !res.body) {
    const bodyText = await res.text().catch(() => '')
    if (!bodyText) {
      // a 200 with no body is an empty stream, which is transient — say so in
      // terms the panel can classify rather than a bare "chat 200"
      throw new Error(`provider-error: ${res.ok ? 'The AI stream ended without a reply.' : `chat ${res.status}`}`)
    }
    // Keep the body verbatim: it carries the server's structured report
    // (kind, retryable, retryAfterSeconds, provider detail), which is what
    // lets the panel say whether a retry will help instead of guessing from
    // a message string. Same `"<status> <statusText>: <body>"` shape the JSON
    // request path throws, so one parser reads both.
    throw new Error(`${res.status} ${res.statusText}: ${bodyText}`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  // a mutable holder, not bare locals: the events are parsed inside a
  // closure, and TypeScript's flow analysis cannot see assignments made there
  const seen: {
    done: Extract<AiChatStreamEvent, { type: 'done' }> | null
    error: Extract<AiChatStreamEvent, { type: 'error' }> | null
  } = { done: null, error: null }
  const handleLine = (line: string): void => {
    if (!line) return
    try {
      const event = JSON.parse(line) as AiChatStreamEvent
      if (event.type === 'done') seen.done = event
      if (event.type === 'error') seen.error = event
      options.onEvent?.(event)
    } catch { /* skip malformed line */ }
  }
  for (;;) {
    const { value, done: streamDone } = await reader.read()
    if (streamDone) break
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      handleLine(line)
      newline = buffer.indexOf('\n')
    }
  }
  // a proxy that closed the connection mid-write must not swallow the final
  // event: the tail after the last newline is a complete line that simply
  // never got its terminator
  handleLine(buffer.trim())
  buffer = ''
  if (!seen.done) {
    // the server names its failures (quota-exhausted, no-key, provider-error)
    // — surface its own words instead of a vague stream complaint
    const streamError = seen.error
    if (streamError) {
      // re-throw the report intact: the panel reads `kind`/`retryable`/
      // `retryAfterSeconds` from it, so flattening it to a string here would
      // throw away the one thing that makes the retry honest
      throw new Error(JSON.stringify({
        error: streamError.error,
        message: streamError.message,
        kind: streamError.kind,
        detail: streamError.detail,
        retryable: streamError.retryable,
        retryAfterSeconds: streamError.retryAfterSeconds,
        provider: streamError.provider,
        model: streamError.model,
        httpStatus: streamError.httpStatus,
      }))
    }
    throw new Error('The AI assistant stream ended without a reply.')
  }
  return seen.done
}

/* ---------- character tracker ---------- */

export interface BookCharacter {
  id: string
  name: string
  aliases: string[]
  description: string
  userEdited: boolean
  firstSection: number | null
  lastSection: number | null
  mentionCount: number
  appearances: { section_index: number; mentions: number }[]
}

export interface CharacterExtractionEstimate {
  /** e.g. "≈ 24 requests · about 6 min" */
  note: string
  requests: number
  minutes: number | null
}

/** what the next cast extraction would cost — one chapter is one request */
export async function estimateCharacterExtraction(
  bookId: string,
  currentSection: number,
  allowSpoilers: boolean,
): Promise<CharacterExtractionEstimate> {
  const query = new URLSearchParams({
    currentSection: String(currentSection),
    allowSpoilers: allowSpoilers ? 'true' : 'false',
  })
  return request<CharacterExtractionEstimate>(`/api/ai/characters/${bookId}/estimate?${query}`, {
    signal: AbortSignal.timeout(12_000),
  })
}

export async function listBookCharacters(
  bookId: string, maxSection?: number, signal?: AbortSignal,
): Promise<{ characters: BookCharacter[]; extractedThrough: number }> {
  const q = maxSection != null ? `?maxSection=${maxSection}` : ''
  return request(`/api/ai/characters/${encodeURIComponent(bookId)}${q}`, { signal })
}

export type CharacterExtractionDiagnosticCode =
  | 'no-index'
  | 'no-config'
  | 'rate-limit'
  | 'quota'
  | 'auth'
  | 'context-limit'
  | 'model-unavailable'
  | 'invalid-response'
  | 'timeout'
  | 'network'
  | 'provider'

export interface CharacterExtractionDiagnostic {
  code: CharacterExtractionDiagnosticCode
  title: string
  message: string
  detail?: string | null
  httpStatus?: number | null
  retryAfterSeconds?: number | null
  provider?: string
  model?: string
  section?: number
}

export type CharacterExtractionScope = 'section' | 'walk'

export async function extractBookCharacters(
  bookId: string,
  currentSection: number,
  allowSpoilers: boolean,
  scope?: CharacterExtractionScope,
): Promise<CharacterExtractionResult> {
  return request(`/api/ai/characters/${encodeURIComponent(bookId)}/extract`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentSection, allowSpoilers, scope }),
  })
}

export async function ensureBookCharacters(
  bookId: string, currentSection: number, allowSpoilers: boolean,
): Promise<{ extracted: boolean; characters: BookCharacter[] }> {
  return request(`/api/ai/characters/${encodeURIComponent(bookId)}/ensure`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentSection, allowSpoilers }),
  })
}

export type CharacterExtractionResult = {
  extractedSections: number
  throughSection: number
  /** which chapters the run read */
  scope: CharacterExtractionScope
  /** scope 'section': the chapter that was read */
  section: number | null
  alreadyCovered: boolean
  created: number
  updated: number
  failedSections: number
  quotaExhausted: boolean
  error: string | null
  diagnostic: CharacterExtractionDiagnostic | null
  extractedThrough: number
}

export type CharacterExtractionJobStatus = 'queued' | 'running' | 'completed' | 'failed'

export interface CharacterExtractionJob {
  id: string
  bookId: string
  status: CharacterExtractionJobStatus
  statusText: string
  /** the reader paused this job — render the pause state from here */
  paused?: boolean
  done: number
  failed: number
  /** chapters the job set out to read (0 until the first batch is planned) */
  total: number
  /** 0-100 when the total is known */
  percent: number | null
  /** the chapter most recently read */
  currentSection: number
  currentChapter: string | null
  /** characters the job has written so far */
  characters: number
  retryCount: number
  retryAt: number | null
  lastErrorKind: string | null
  throughSection: number
  result: (Omit<CharacterExtractionResult, 'extractedThrough'> & { extractedThrough?: number }) | null
  error: string | null
  createdAt: number
  updatedAt: number
}

/** One event on a live extraction job. */
export type CharacterJobEvent =
  | { type: 'snapshot' | 'progress' | 'done'; job: CharacterExtractionJob }
  | {
      type: 'characters'
      section: number
      chapter: string | null
      created: { id: string; name: string; description: string; aliases: string[] }[]
      updated: { id: string; name: string; description: string; aliases: string[] }[]
    }
  | { type: 'pacing'; waitMs: number; reason: string; section: number | null }
  | { type: 'error'; job: CharacterExtractionJob; message: string }

export async function startBookCharacterExtractionJob(
  bookId: string,
  currentSection: number,
  allowSpoilers: boolean,
  scope?: CharacterExtractionScope,
): Promise<{ job: CharacterExtractionJob }> {
  return request(`/api/ai/characters/${encodeURIComponent(bookId)}/extract/background`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentSection, allowSpoilers, scope }),
  })
}

export async function getBookCharacterExtractionJob(jobId: string): Promise<{ job: CharacterExtractionJob }> {
  return request(`/api/ai/character-jobs/${encodeURIComponent(jobId)}`)
}

/** Pause keeps the job alive and resumable; stop ends it, keeping the chapters
 *  it already extracted. */
export async function controlCharacterExtractionJob(
  jobId: string,
  action: 'pause' | 'resume' | 'stop',
): Promise<{ job: CharacterExtractionJob }> {
  return request(`/api/ai/character-jobs/${encodeURIComponent(jobId)}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  })
}

/** Follow a running job live (NDJSON). Resolves when the job reaches a terminal
 *  state or the caller aborts. Falls back to polling in the caller. */
export async function streamCharacterExtractionJob(
  jobId: string,
  options: { signal?: AbortSignal; onEvent?: (event: CharacterJobEvent) => void } = {},
): Promise<void> {
  const res = await authenticatedFetch(`/api/ai/character-jobs/${encodeURIComponent(jobId)}/stream`, {
    signal: options.signal,
  })
  if (!res.ok || !res.body) return // the caller polls instead
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line) {
        try {
          const event = JSON.parse(line) as CharacterJobEvent
          options.onEvent?.(event)
          if (event.type === 'done' || (event.type === 'error' && event.job.status === 'failed')) {
            // terminal: every job event has a job, so this is safe to read
            return
          }
        } catch { /* skip a malformed line */ }
      }
      newline = buffer.indexOf('\n')
    }
  }
}

export async function updateBookCharacter(
  bookId: string,
  id: string,
  patch: { name?: string; description?: string; aliases?: string[] },
): Promise<{ character: BookCharacter }> {
  return request(`/api/ai/characters/${encodeURIComponent(bookId)}/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function deleteBookCharacter(bookId: string, id: string): Promise<{ ok: boolean }> {
  return request(`/api/ai/characters/${encodeURIComponent(bookId)}/${id}`, { method: 'DELETE' })
}

/* ---------- theatre mode (dialogue attribution + voice casting) ---------- */

export interface DialogueSegment {
  quote: string
  speaker: string
  speakerId: string | null
}

export type DialogueMapStatus =
  | 'ready' | 'empty' | 'missing' | 'needs-index' | 'no-config' | 'quota' | 'error'

export interface DialogueMapState {
  status: DialogueMapStatus
  segments: DialogueSegment[]
  error?: string | null
}

export interface BookVoiceState {
  narratorVoice: string | null
  theatreEnabled: boolean
  voices: Record<string, { voice: string }>
}

export async function getDialogueMap(
  bookId: string,
  sectionIndex: number,
  currentSection: number,
  allowSpoilers = false,
): Promise<DialogueMapState> {
  const query = new URLSearchParams({
    currentSection: String(Math.max(0, currentSection)),
    allowSpoilers: String(allowSpoilers),
  })
  return request(`/api/ai/dialogue/${encodeURIComponent(bookId)}/${sectionIndex}?${query}`)
}

export async function extractDialogueSection(
  bookId: string,
  sectionIndex: number,
  currentSection: number,
  allowSpoilers = false,
): Promise<DialogueMapState> {
  return request(`/api/ai/dialogue/${encodeURIComponent(bookId)}/extract`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sectionIndex, currentSection, allowSpoilers }),
  })
}

export async function getDialogueVoices(bookId: string): Promise<BookVoiceState> {
  return request(`/api/ai/dialogue/${encodeURIComponent(bookId)}/voices`)
}

export async function saveDialogueVoices(
  bookId: string,
  patch: { narratorVoice?: string | null; theatreEnabled?: boolean; voices?: Record<string, { voice: string }> },
): Promise<BookVoiceState> {
  return request(`/api/ai/dialogue/${encodeURIComponent(bookId)}/voices`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function autoAssignDialogueVoices(bookId: string): Promise<BookVoiceState> {
  return request(`/api/ai/dialogue/${encodeURIComponent(bookId)}/voices/auto`, { method: 'POST' })
}

/* ---------- book index for AI retrieval ---------- */

export const AI_INDEX_FORMAT_VERSION = 3

export interface AiBookIndexStatus {
  indexed: boolean
  contentHash: string | null
  chunkCount: number
  indexedAt: number | null
  formatVersion: number
  sections: number
  chunks: number
}

export async function getBookIndexStatus(bookId: string): Promise<AiBookIndexStatus> {
  return request(`/api/ai/index/${encodeURIComponent(bookId)}`)
}

export async function indexBookSections(
  bookId: string,
  sections: { index: number; label?: string; text: string }[],
): Promise<{ ok: true; contentHash: string; chunkCount: number; truncated: boolean }> {
  return request(`/api/ai/index/${encodeURIComponent(bookId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sections }),
  })
}

export async function listAiModels(): Promise<{ models: string[] }> {
  return request('/api/ai/models')
}

/** list models for a config the reader is still typing — nothing is saved */
export async function listAiModelsDraft(draft: {
  provider: string
  baseUrl: string
  apiKey?: string
  model?: string
}): Promise<{ models: string[] }> {
  return request('/api/ai/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draft),
  })
}

export async function listAnnotations(bookId: string): Promise<Annotation[]> {
  return request<Annotation[]>('/api/books/' + bookId + '/annotations')
}

export async function createAnnotation(
  bookId: string,
  input: AnnotationInput,
): Promise<Annotation> {
  return request<Annotation>('/api/books/' + bookId + '/annotations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function updateAnnotation(
  id: string,
  patch: Partial<Pick<Annotation, 'kind' | 'color' | 'note' | 'excerpt' | 'cfi' | 'style' | 'global'>>,
): Promise<Annotation> {
  return request<Annotation>('/api/annotations/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function deleteAnnotation(id: string): Promise<void> {
  await request('/api/annotations/' + id, { method: 'DELETE' })
}

export async function listBookmarks(bookId: string): Promise<Bookmark[]> {
  return request<Bookmark[]>('/api/books/' + bookId + '/bookmarks')
}

export async function createBookmark(
  bookId: string,
  cfi: string,
  label: string,
): Promise<Bookmark> {
  return request<Bookmark>('/api/books/' + bookId + '/bookmarks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cfi, label }),
  })
}

export async function deleteBookmark(id: string): Promise<void> {
  await request('/api/bookmarks/' + id, { method: 'DELETE' })
}

export async function listBookNotes(bookId: string): Promise<BookNote[]> {
  return request<BookNote[]>('/api/books/' + bookId + '/notes')
}

export async function createBookNote(bookId: string, content: string): Promise<BookNote> {
  return request<BookNote>('/api/books/' + bookId + '/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  })
}

export async function updateBookNote(id: string, content: string): Promise<BookNote> {
  return request<BookNote>('/api/notes/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  })
}

export async function deleteBookNote(id: string): Promise<void> {
  await request('/api/notes/' + id, { method: 'DELETE' })
}

export async function exportBookNotes(bookId: string): Promise<void> {
  const res = await authedFetch(apiUrl(`/api/books/${encodeURIComponent(bookId)}/notes/export.md`))
  if (!res.ok) throw new Error(`export failed: ${res.status}`)
  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const match = disposition.match(/filename="?([^";]+)"?/)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = match?.[1] ?? 'notes.md'
  a.click()
  URL.revokeObjectURL(url)
}

export interface ProofreadRuleInput {
  bookId?: string | null
  pattern: string
  replacement?: string
  caseSensitive?: boolean
  wholeWord?: boolean
  isRegex?: boolean
}

export async function listProofreadRules(bookId: string): Promise<{ rules: ProofreadRule[] }> {
  return request('/api/proofread/rules?book_id=' + encodeURIComponent(bookId))
}

export async function createProofreadRule(input: ProofreadRuleInput): Promise<{ rule: ProofreadRule }> {
  return request('/api/proofread/rules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function updateProofreadRule(
  id: string,
  patch: Partial<Omit<ProofreadRuleInput, 'bookId'>> & { enabled?: boolean },
): Promise<{ rule: ProofreadRule }> {
  return request('/api/proofread/rules/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function deleteProofreadRule(id: string): Promise<{ ok: boolean }> {
  return request('/api/proofread/rules/' + encodeURIComponent(id), { method: 'DELETE' })
}

export interface MoodResult {
  cached: boolean
  mood: string | null
  intensity: number | null
  source: 'ai' | 'local' | null
}

export async function getSectionMood(bookId: string, section: number, contentHash: string): Promise<MoodResult> {
  return request(`/api/mood/${encodeURIComponent(bookId)}/${section}?hash=${encodeURIComponent(contentHash)}`)
}

export async function classifySectionMood(
  bookId: string,
  section: number,
  text: string,
  title: string,
  contentHash: string,
): Promise<MoodResult> {
  return request(`/api/mood/${encodeURIComponent(bookId)}/${section}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, title, contentHash }),
  })
}

export async function getMoodContext(
  bookId: string,
  section: number,
  contextHash: string,
): Promise<MoodResult> {
  return request(`/api/mood/${encodeURIComponent(bookId)}/${section}/context/${encodeURIComponent(contextHash)}`)
}

export async function classifyMoodContext(
  bookId: string,
  section: number,
  text: string,
  title: string,
  contextHash: string,
): Promise<MoodResult> {
  return request(`/api/mood/${encodeURIComponent(bookId)}/${section}/context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, title, contextHash }),
  })
}

// drop every cached section mood so the next chapter loads classify afresh
// (with the AI provider once one is configured)
export async function reclassifyBookMoods(bookId: string): Promise<{ ok: boolean }> {
  return request(`/api/mood/${encodeURIComponent(bookId)}`, { method: 'DELETE' })
}

export interface MusicTrack {
  id: string
  title: string
  artist: string
  license: string
  file: string
}

export async function searchMusic(mood: string): Promise<{ tracks: MusicTrack[] }> {
  return request('/api/music/search?mood=' + encodeURIComponent(mood))
}

export const musicStreamUrl = (track: MusicTrack): string =>
  apiUrl(`/api/music/stream?url=${encodeURIComponent(track.file)}`)

/** the mood-music stream goes through fetch (it is decoded with WebAudio), so
 *  it must carry the token rather than being used as a bare media `src` */
export const fetchMusicStream = (track: MusicTrack, signal?: AbortSignal): Promise<Response> =>
  authedFetch(musicStreamUrl(track), signal ? { signal } : {})
