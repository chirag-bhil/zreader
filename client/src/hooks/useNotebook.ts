import { useCallback, useEffect, useRef, useState } from 'react'
import * as api from '../api'
import { createCfiLocationMatcher, isCfiInLocation } from '../lib/cfi'
import { queueOfflineMutation } from '../lib/offline'
import type { Annotation, AnnotationInput, Bookmark, BookNote } from '../types'

export function useNotebook(bookId: string) {
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  const [notes, setNotes] = useState<BookNote[]>([])
  const [loading, setLoading] = useState(true)
  // live mirrors for async flows that must decide against the latest list
  const bookmarksRef = useRef(bookmarks)
  useEffect(() => { bookmarksRef.current = bookmarks }, [bookmarks])
  const bookmarkOpRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    let cancelled = false
    // drop the previous book's rows first — a list that fails to load must
    // show "nothing", not another book's highlights
    setAnnotations([])
    setBookmarks([])
    setNotes([])
    setLoading(true)
    // allSettled, not all: these are three independent endpoints (offline,
    // only annotations + bookmarks are in the service-worker cache), so one
    // rejection used to blank out the two that had loaded fine
    void Promise.allSettled([
      api.listAnnotations(bookId),
      api.listBookmarks(bookId),
      api.listBookNotes(bookId),
    ]).then(([ann, bm, nt]) => {
      if (cancelled) return
      if (ann.status === 'fulfilled') setAnnotations(ann.value)
      else console.error('Failed to load annotations', ann.reason)
      if (bm.status === 'fulfilled') setBookmarks(bm.value)
      else console.error('Failed to load bookmarks', bm.reason)
      if (nt.status === 'fulfilled') setNotes(nt.value)
      else console.error('Failed to load book notes', nt.reason)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [bookId])

  const addAnnotation = useCallback(async (input: AnnotationInput):
    Promise<Annotation | null> => {
    // optimistic insert with a client id — offline it is queued for sync
    const local: Annotation = {
      id: crypto.randomUUID(),
      book_id: bookId,
      cfi: input.cfi,
      kind: input.kind,
      color: input.color ?? null,
      note: input.note ?? null,
      excerpt: input.excerpt ?? null,
      style: input.style ?? null,
      global: input.global ?? false,
      created_at: Date.now(),
      updated_at: Date.now(),
    }
    setAnnotations(prev => [local, ...prev])
    try {
      const row = await api.createAnnotation(bookId, { ...input, id: local.id })
      setAnnotations(prev => prev.map(a => (a.id === local.id ? { ...a, ...row } : a)))
      return row
    } catch (err) {
      console.warn('Annotation queued for sync (offline?)', err)
      void queueOfflineMutation('annotation-add', bookId, { ...local })
      return local
    }
  }, [bookId])

  const updateAnnotation = useCallback(async (
    id: string,
    patch: Partial<Pick<Annotation, 'kind' | 'color' | 'note' | 'excerpt' | 'cfi' | 'style' | 'global'>>,
  ) => {
    // optimistic — the overlay re-draws immediately even offline
    setAnnotations(prev => prev.map(a => (a.id === id ? { ...a, ...patch } : a)))
    try {
      const row = await api.updateAnnotation(id, patch)
      setAnnotations(prev => prev.map(a => (a.id === id ? { ...a, ...row } : a)))
    } catch (err) {
      console.warn('Annotation update queued for sync (offline?)', err)
      void queueOfflineMutation('annotation-patch', bookId, { id, patch })
    }
  }, [bookId])

  const removeAnnotation = useCallback(async (id: string) => {
    setAnnotations(prev => prev.filter(a => a.id !== id))
    try {
      await api.deleteAnnotation(id)
    } catch (err) {
      console.warn('Annotation delete queued for sync (offline?)', err)
      void queueOfflineMutation('annotation-delete', bookId, { id })
    }
  }, [bookId])

  const addBookmark = useCallback(async (cfi: string, label: string):
    Promise<Bookmark | null> => {
    try {
      const row = await api.createBookmark(bookId, cfi, label)
      setBookmarks(prev => [row, ...prev])
      return row
    } catch (err) {
      console.error('Failed to save bookmark', err)
      return null
    }
  }, [bookId])

  const removeBookmark = useCallback(async (id: string) => {
    try {
      await api.deleteBookmark(id)
      setBookmarks(prev => prev.filter(b => b.id !== id))
    } catch (err) {
      console.error('Failed to delete bookmark', err)
    }
  }, [])

  const isBookmarkedAt = useCallback((cfi: string): boolean => {
    return bookmarks.some(b => isCfiInLocation(b.cfi, cfi))
  }, [bookmarks])

  const toggleBookmark = useCallback(async (cfi: string, label: string):
    Promise<boolean> => {
    // serialize toggles: an optimistic remove and a re-add racing each
    // other would duplicate the row when the delete fails and rolls back
    // (old id restored + new row created). Decisions read the LIVE list.
    const prev = bookmarkOpRef.current
    let release!: () => void
    bookmarkOpRef.current = new Promise<void>(res => { release = res })
    await prev
    try {
      const list = bookmarksRef.current
      const matches = list.filter(b => isCfiInLocation(b.cfi, cfi))
      if (matches.length) {
        setBookmarks(prev => prev.filter(b => !isCfiInLocation(b.cfi, cfi)))
        const failed: string[] = []
        await Promise.all(matches.map(m => api.deleteBookmark(m.id).catch(() => {
          failed.push(m.id)
        })))
        // roll back the optimistic removal if the server rejected it — the
        // ribbon must not show unchecked while the bookmark still exists
        if (failed.length && bookmarksRef.current.some(b => failed.includes(b.id))) {
          setBookmarks(prev => [...prev, ...bookmarksRef.current.filter(b => failed.includes(b.id))])
        }
        return false
      }
      const exact = list.find(b => b.cfi === cfi)
      try {
        const row = await api.createBookmark(bookId, cfi, label)
        setBookmarks(prev => [row, ...prev.filter(b => b.id !== exact?.id)])
        return true
      } catch (err) {
        console.error('Failed to save bookmark', err)
        return false
      }
    } finally {
      release()
    }
  }, [bookId])

  const matchingBookmarks = useCallback((cfi: string): Bookmark[] => {
    const matcher = createCfiLocationMatcher(cfi)
    return bookmarks.filter(b => matcher(b.cfi))
  }, [bookmarks])

  const addNote = useCallback(async (content: string): Promise<BookNote | null> => {
    try {
      const row = await api.createBookNote(bookId, content)
      setNotes(prev => [row, ...prev])
      return row
    } catch (err) {
      console.error('Failed to save note', err)
      return null
    }
  }, [bookId])

  const updateNote = useCallback(async (id: string, content: string) => {
    try {
      const row = await api.updateBookNote(id, content)
      setNotes(prev => prev.map(n => (n.id === id ? row : n)))
    } catch (err) {
      console.error('Failed to update note', err)
    }
  }, [])

  const removeNote = useCallback(async (id: string) => {
    try {
      await api.deleteBookNote(id)
      setNotes(prev => prev.filter(n => n.id !== id))
    } catch (err) {
      console.error('Failed to delete note', err)
    }
  }, [])

  return {
    annotations,
    bookmarks,
    notes,
    loading,
    addAnnotation,
    updateAnnotation,
    removeAnnotation,
    addBookmark,
    removeBookmark,
    toggleBookmark,
    isBookmarkedAt,
    matchingBookmarks,
    addNote,
    updateNote,
    removeNote,
  }
}