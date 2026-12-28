import { useCallback, useEffect, useRef, useState } from 'react'
import { deleteBook, listBooks, updateBook } from '../api'
import type { Book, BookPatch } from '../types'

export function useBooks() {
  const [books, setBooks] = useState<Book[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Two ordering tokens. refreshId marks which refresh is currently the
  // newest, writeId marks local mutations (delete, edit, upload). A response
  // only lands while it is still the newest request AND no local write
  // happened while it was in flight — otherwise a snapshot taken before the
  // user favourited or removed a book arrives late and quietly reverts what
  // they just did, and two overlapping refreshes let the slower one win.
  const refreshIdRef = useRef(0)
  const writeIdRef = useRef(0)

  const refresh = useCallback(async () => {
    const id = ++refreshIdRef.current
    const writeId = writeIdRef.current
    // background refreshes (collection toggles, imports, pull-to-refresh)
    // must not flash the loading empty-state or reset scroll position —
    // only the very first load shows the spinner
    setBooks(prev => {
      if (!prev.length) queueMicrotask(() => setLoading(true))
      return prev
    })
    // a failed first load retries itself — the dev server (and Docker
    // restarts) go down for a second or two, and an open tab must not sit
    // on the spinner or a false "empty library" because its one request
    // raced the restart. Keeps trying for about a minute before surfacing
    // the error (which still offers Try again).
    const delays = [1500, 3000, 5000, 5000, 5000, 5000, 8000, 8000, 8000, 8000]
    for (let attempt = 0; ; attempt++) {
      // a newer refresh started: it owns the spinner and the result, so this
      // one stops retrying instead of fighting it for the last write
      if (id !== refreshIdRef.current) return
      try {
        const list = await listBooks()
        if (id !== refreshIdRef.current) return
        // a local write landed while this request was out — local state is
        // newer than the snapshot, so drop the snapshot rather than undo it
        if (writeId === writeIdRef.current) setBooks(list)
        setError(null)
        break
      } catch (err) {
        if (id !== refreshIdRef.current) return
        if (attempt >= delays.length) {
          setError(err instanceof Error ? err.message : 'Failed to load library')
          break
        }
        await new Promise(resolve => setTimeout(resolve, delays[attempt]))
      }
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const remove = useCallback(async (id: string) => {
    await deleteBook(id)
    writeIdRef.current++
    setBooks(prev => prev.filter(b => b.id !== id))
    // evict the book's file + cover from the offline cache
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      void navigator.serviceWorker.controller.postMessage({ type: 'zr:invalidate-book', bookId: id })
    }
  }, [])

  const addBook = useCallback((book: Book) => {
    writeIdRef.current++
    setBooks(prev => [book, ...prev])
  }, [])

  const update = useCallback(async (id: string, patch: BookPatch): Promise<Book> => {
    const updated = await updateBook(id, patch)
    writeIdRef.current++
    setBooks(prev => prev.map(b => b.id === id ? updated : b))
    return updated
  }, [])

  const updateProgress = useCallback((id: string, fraction: number | null) => {
    writeIdRef.current++
    setBooks(prev => prev.map(b => b.id === id ? { ...b, progress_fraction: fraction } : b))
  }, [])

  return { books, loading, error, refresh, remove, addBook, update, updateProgress }
}