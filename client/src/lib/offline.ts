/* Offline mutation queue: progress + annotation changes made while the
   device is offline are persisted in IndexedDB and replayed against the
   API when the connection returns (replayed in order, idempotently —
   annotation adds carry the client-generated id so the server upserts). */

import { authHeaders } from './auth'

export type OfflineMutationKind =
  | 'progress'
  | 'annotation-add'
  | 'annotation-patch'
  | 'annotation-delete'

export interface OfflineMutation {
  /** local sequence id (uuid) */
  id: string
  kind: OfflineMutationKind
  bookId: string
  payload: Record<string, unknown>
  ts: number
}

const DB_NAME = 'zreader-offline'
const STORE = 'mutations'

let dbPromise: Promise<IDBDatabase> | null = null

const openDb = (): Promise<IDBDatabase> => {
  if (dbPromise) return dbPromise
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  // a failed open (Safari private mode, storage pressure) must not be cached
  // forever — that left the queue permanently dead until a full reload
  pending.catch(() => {
    if (dbPromise === pending) dbPromise = null
  })
  dbPromise = pending
  return pending
}

const withStore = async <T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = fn(tx.objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** queue a mutation; progress entries are coalesced to the LATEST per book */
export async function queueOfflineMutation(
  kind: OfflineMutationKind,
  bookId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    if (kind === 'progress') {
      // drop any pending progress for this book — only the latest matters
      const req = store.openCursor()
      req.onsuccess = () => {
        const cursor = req.result
        if (cursor) {
          if (cursor.value?.kind === 'progress' && cursor.value?.bookId === bookId) {
            cursor.delete()
          }
          cursor.continue()
        } else {
          store.add({ id: crypto.randomUUID(), kind, bookId, payload, ts: Date.now() })
        }
      }
    } else {
      store.add({ id: crypto.randomUUID(), kind, bookId, payload, ts: Date.now() })
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  void countOfflineMutations().then(notify)
}

/* Replay order within the same millisecond. `ts` alone ties constantly (Date
   .now() is ms-resolution and a burst of edits lands in one tick) and
   getAll order is unspecified, so an annotation-patch could replay before the
   annotation-add that creates its target — that 404s and, because the flush
   stops at the first failure, wedges the queue permanently. Creates must
   therefore come before the mutations that depend on them. */
const KIND_ORDER: Record<OfflineMutationKind, number> = {
  progress: 0,
  'annotation-add': 1,
  'annotation-patch': 2,
  'annotation-delete': 3,
}

/** replay order: by time, then by kind so creates precede dependent edits */
export function sortMutations(list: OfflineMutation[]): OfflineMutation[] {
  return [...list].sort((a, b) => a.ts - b.ts || KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
}

/** a vanished book/annotation can never be delivered — drop it instead of
 *  wedging every mutation queued behind it */
export function isTerminalReplayStatus(status: number): boolean {
  return status === 404 || status === 410
}

export async function listOfflineMutations(): Promise<OfflineMutation[]> {
  const all = await withStore('readonly', store => store.getAll() as IDBRequest<OfflineMutation[]>)
  return sortMutations(all)
}

export async function countOfflineMutations(): Promise<number> {
  return (await listOfflineMutations()).length
}

export async function removeOfflineMutations(ids: string[]): Promise<void> {
  if (!ids.length) return
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    for (const id of ids) store.delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  void countOfflineMutations().then(notify)
}

/** replay one queued mutation; throws unless the server accepted it */
async function sendOfflineMutation(m: OfflineMutation): Promise<Response> {
  const json = { 'Content-Type': 'application/json' }
  if (m.kind === 'progress') {
    const { cfi, fraction } = m.payload as { cfi: string | null; fraction: number | null }
    return fetch(`/api/books/${m.bookId}/progress`, {
      method: 'PATCH', headers: authHeaders(json), body: JSON.stringify({ cfi, fraction }),
    })
  }
  if (m.kind === 'annotation-add') {
    return fetch(`/api/books/${m.bookId}/annotations`, {
      method: 'POST', headers: authHeaders(json), body: JSON.stringify(m.payload),
    })
  }
  if (m.kind === 'annotation-patch') {
    const { id, patch } = m.payload as { id: string; patch: Record<string, unknown> }
    return fetch(`/api/annotations/${id}`, {
      method: 'PATCH', headers: authHeaders(json), body: JSON.stringify(patch),
    })
  }
  const { id } = m.payload as { id: string }
  return fetch(`/api/annotations/${id}`, { method: 'DELETE', headers: authHeaders() })
}

/** replay queued mutations in order; stops at the first failure and keeps
 *  the remainder queued. Returns { flushed, remaining } */
let flushing = false

export async function flushOfflineQueue(): Promise<{ flushed: number; remaining: number }> {
  // the `online` event and the 30s interval can both fire a flush; without this
  // guard two runs read the same rows and replay every mutation twice
  if (flushing) return { flushed: 0, remaining: await countOfflineMutations() }
  flushing = true
  try {
    const mutations = await listOfflineMutations()
    if (!mutations.length) return { flushed: 0, remaining: 0 }
    const done: string[] = []
    for (const m of mutations) {
      try {
        const res = await sendOfflineMutation(m)
        // fetch only rejects on a network failure — a 4xx/5xx resolves happily.
        // Treating that as delivered deleted the row, so an offline highlight
        // or reading position was lost for good on any server error.
        if (isTerminalReplayStatus(res.status)) {
          console.warn(`[offline] dropping ${m.kind} for missing target (${res.status})`)
          done.push(m.id)
          continue
        }
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
        done.push(m.id)
      } catch {
        break
      }
    }
    await removeOfflineMutations(done)
    const remaining = mutations.length - done.length
    return { flushed: done.length, remaining }
  } finally {
    flushing = false
  }
}

type SyncListener = (pending: number) => void
const listeners = new Set<SyncListener>()
let lastPending = 0

export function onOfflineSyncChange(fn: SyncListener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function notify(pending: number) {
  if (pending !== lastPending) {
    lastPending = pending
    for (const fn of listeners) fn(pending)
  }
}

let syncStarted = false

/** wire up automatic sync: flush on reconnect + every 30s while pending,
 *  and broadcast the pending count (drives the library offline banner) */
export function startOfflineSync(): void {
  if (syncStarted) return
  syncStarted = true
  const tick = () => {
    if (navigator.onLine) {
      void flushOfflineQueue().then(r => notify(r.remaining))
    }
  }
  window.addEventListener('online', tick)
  window.setInterval(tick, 30_000)
  void countOfflineMutations().then(notify)
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && !navigator.onLine
}

/* ---- service-worker book-cache management (offline reading) ---- */

const swMessage = <T>(type: string, data: Record<string, unknown> = {}): Promise<T | null> => {
  return new Promise(resolve => {
    const controller = navigator.serviceWorker?.controller
    if (!controller) return resolve(null)
    const channel = new MessageChannel()
    channel.port1.onmessage = (e: MessageEvent) => resolve(e.data as T)
    controller.postMessage({ type, ...data }, [channel.port2])
    setTimeout(() => resolve(null), 4000)
  })
}

export const getOfflineBookIds = (): Promise<string[] | null> =>
  swMessage<{ bookIds: string[] }>('zr:offline-books').then(r => r?.bookIds ?? null)

export const cacheBookOffline = (bookId: string): Promise<boolean> =>
  swMessage<{ ok: boolean }>('zr:cache-book', { bookId }).then(r => r?.ok ?? false)

export const uncacheBookOffline = (bookId: string): Promise<boolean> =>
  swMessage<{ ok: boolean }>('zr:uncache-book', { bookId }).then(r => r?.ok ?? false)
