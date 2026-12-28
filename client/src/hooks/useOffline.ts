import { useCallback, useEffect, useRef, useState } from 'react'
import {
  cacheBookOffline,
  getOfflineBookIds,
  onOfflineSyncChange,
  uncacheBookOffline,
} from '../lib/offline'

export interface OfflineState {
  /** book ids with a cached copy in the service worker (offline-readable) */
  cachedIds: Set<string>
  /** queued offline mutations waiting to sync (progress + annotations) */
  pendingSync: number
  offline: boolean
  /** cache/evict a book for offline reading; returns the new cached state */
  toggleOffline: (bookId: string) => Promise<boolean>
  refreshOffline: () => Promise<void>
}

export function useOffline(): OfflineState {
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set())
  const [pendingSync, setPendingSync] = useState(0)
  const [offline, setOffline] = useState(!navigator.onLine)
  const refreshingRef = useRef(false)

  const refreshOffline = useCallback(async () => {
    if (refreshingRef.current) return
    refreshingRef.current = true
    try {
      const ids = await getOfflineBookIds()
      if (ids) setCachedIds(new Set(ids))
    } finally {
      refreshingRef.current = false
    }
  }, [])

  useEffect(() => {
    void refreshOffline()
    const onLineChange = () => {
      setOffline(!navigator.onLine)
      if (navigator.onLine) void refreshOffline()
    }
    window.addEventListener('online', onLineChange)
    window.addEventListener('offline', onLineChange)
    const offSync = onOfflineSyncChange(setPendingSync)
    return () => {
      window.removeEventListener('online', onLineChange)
      window.removeEventListener('offline', onLineChange)
      offSync()
    }
  }, [refreshOffline])

  const toggleOffline = useCallback(async (bookId: string): Promise<boolean> => {
    const cached = cachedIds.has(bookId)
    const ok = cached
      ? await uncacheBookOffline(bookId)
      : await cacheBookOffline(bookId)
    if (ok) {
      setCachedIds(prev => {
        const next = new Set(prev)
        if (cached) next.delete(bookId)
        else next.add(bookId)
        return next
      })
      return !cached
    }
    return cached
  }, [cachedIds])

  return { cachedIds, pendingSync, offline, toggleOffline, refreshOffline }
}
