/* zreader service worker: offline-first for the app shell + assets,
   cache-first for book files (offline reading), network for the API.
   All cache.put() calls are guarded — a quota rejection must never turn a
   working online download into a network error. */

const SHELL = '/'
// bump the version whenever the cache policy changes — activate purges any
// cache that isn't the current one, so old hashed bundles never accumulate
const ASSETS = 'zreader-assets-v3'
const BOOKS = 'zreader-books'
const MAX_BOOK_CACHE_BYTES = 600 * 1024 * 1024

const putSafe = (cache, req, resp) => cache.put(req, resp).catch(() => {})

// keep the book cache within a budget: drop the largest entries first
const evict = async (cache, keepBytes) => {
  try {
    const keys = await cache.keys()
    const metas = await Promise.all(keys.map(async k => {
      const r = await cache.match(k)
      const len = Number(r?.headers?.get('content-length') ?? 0) || 0
      return { k, len }
    }))
    let total = metas.reduce((s, m) => s + m.len, 0)
    for (const m of [...metas].sort((a, b) => b.len - a.len)) {
      if (total <= keepBytes) break
      await cache.delete(m.k)
      total -= m.len
    }
  } catch {
    /* best effort */
  }
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(ASSETS).then(cache => cache.addAll([SHELL, '/index.html', '/manifest.webmanifest'])).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== ASSETS && k !== BOOKS).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})
self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== location.origin) return

  // book files: cache-first so books open offline (quota guard: a full
  // cache must never break an online download)
  if (url.pathname.match(/^\/api\/books\/[^/]+\/file$/)) {
    event.respondWith(
      caches.open(BOOKS).then(async cache => {
        const hit = await cache.match(req)
        if (hit) return hit
        const resp = await fetch(req)
        if (resp.ok) {
          await putSafe(cache, req, resp.clone())
          void evict(cache, MAX_BOOK_CACHE_BYTES)
        }
        return resp
      }),
    )
    return
  }

  // covers: network-first (revalidation) so a re-downloaded cover shows up,
  // falling back to the cached copy offline
  if (url.pathname.match(/^\/api\/books\/[^/]+\/cover$/)) {
    event.respondWith(
      caches.open(BOOKS).then(async cache => {
        const hit = await cache.match(req)
        return fetch(req).then(resp => {
          if (resp.ok) putSafe(cache, req, resp.clone())
          return resp
        }).catch(() => hit)
      }),
    )
    return
  }

  // offline-safe reads: library list + per-book notebook data are cached
  // network-first (revalidate online, fall back to the last good copy
  // offline) so a cached book remains browsable and its highlights and
  // journal notes remain visible without a connection
  if (url.pathname === '/api/books' || url.pathname.match(/^\/api\/books\/[^/]+\/(annotations|bookmarks|notes)$/)) {
    event.respondWith(
      caches.open(BOOKS).then(cache =>
        fetch(req)
          .then(resp => {
            if (resp.ok) putSafe(cache, req, resp.clone())
            return resp
          })
          .catch(() => cache.match(req)),
      ),
    )
    return
  }

  // API: never cache (the writes above are the only cached reads)
  if (url.pathname.startsWith('/api/')) return

  // navigations: network-first, fall back to the cached shell
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(resp => {
          const copy = resp.clone()
          caches.open(ASSETS).then(cache => putSafe(cache, '/index.html', copy))
          return resp
        })
        .catch(() => caches.match('/index.html')),
    )
    return
  }

  // static assets: hashed bundles are immutable — cache-first (the server
  // also serves /assets with max-age=1y), old entries are cleaned when a
  // new release's install runs
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(ASSETS).then(cache =>
        cache.match(req).then(hit => hit || fetch(req).then(resp => {
          if (resp.ok) putSafe(cache, req, resp.clone())
          return resp
        })),
      ),
    )
    return
  }

  // other static files: stale-while-revalidate
  event.respondWith(
    caches.open(ASSETS).then(async cache => {
      const hit = await cache.match(req)
      const refresh = fetch(req)
        .then(resp => {
          if (resp.ok) putSafe(cache, req, resp.clone())
          return resp
        })
        .catch(() => hit)
      return hit || refresh
    }),
  )
})

// evict the cached copy of a book when it's deleted server-side
self.addEventListener('message', event => {
  const { type } = event.data ?? {}
  if (type === 'zr:invalidate-book') {
    const id = String(event.data?.bookId ?? '')
    if (!id) return
    event.waitUntil(
      caches.open(BOOKS).then(cache =>
        cache.keys().then(keys => {
          const doomed = keys.filter(k => k.url.includes(`/books/${id}/`))
          return Promise.all(doomed.map(k => cache.delete(k)))
        }),
      ).catch(() => {}),
    )
    return
  }

  // offline book management from the library UI: list which books are
  // cached, cache one on demand (fetch + put the file), or evict it
  const port = event.ports?.[0]
  if (!port) return
  const bookId = String(event.data?.bookId ?? '')
  if (type === 'zr:offline-books') {
    event.waitUntil(
      caches.open(BOOKS).then(async cache => {
        const keys = await cache.keys()
        const ids = keys
          .map(k => k.url.match(/\/api\/books\/([^/]+)\/file/)?.[1])
          .filter(Boolean)
        port.postMessage({ bookIds: [...new Set(ids)] })
      }).catch(() => port.postMessage({ bookIds: [] })),
    )
    return
  }
  if (type === 'zr:cache-book' && bookId) {
    const target = `/api/books/${bookId}/file`
    event.waitUntil(
      caches.open(BOOKS).then(async cache => {
        const hit = await cache.match(target)
        if (hit) { port.postMessage({ ok: true }); return }
        const resp = await fetch(target)
        if (!resp.ok) { port.postMessage({ ok: false }); return }
        await putSafe(cache, target, resp.clone())
        void evict(cache, MAX_BOOK_CACHE_BYTES)
        port.postMessage({ ok: true })
      }).catch(() => port.postMessage({ ok: false })),
    )
    return
  }
  if (type === 'zr:uncache-book' && bookId) {
    event.waitUntil(
      caches.open(BOOKS).then(async cache => {
        const keys = await cache.keys()
        const doomed = keys.filter(k => k.url.includes(`/books/${bookId}/`))
        await Promise.all(doomed.map(k => cache.delete(k)))
        port.postMessage({ ok: true })
      }).catch(() => port.postMessage({ ok: false })),
    )
    return
  }
})
