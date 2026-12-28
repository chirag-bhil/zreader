import { useCallback, useEffect, useRef } from 'react'
import { classifyMoodContext, classifySectionMood, getMoodContext, getSectionMood } from '../api'
import { moodContextHash } from '../lib/mood'
import type { Mood } from '../lib/mood'

export interface SectionMood {
  mood: Mood
  intensity: number
  source: 'ai' | 'local'
}

// per-book section mood with in-memory cache + in-flight dedupe; the server
// persists every result in section_moods, so each chapter costs at most one
// tiny AI call ever
export function useMood(bookId: string) {
  const cacheRef = useRef<Map<string, SectionMood>>(new Map())
  const inflightRef = useRef<Map<string, Promise<SectionMood | null>>>(new Map())
  const sceneCacheRef = useRef<Map<string, SectionMood>>(new Map())
  const sceneInflightRef = useRef<Map<string, Promise<SectionMood | null>>>(new Map())

  // the hook instance survives an in-place book switch — never let the
  // previous book's moods leak into the new one
  useEffect(() => {
    cacheRef.current.clear()
    inflightRef.current.clear()
    sceneCacheRef.current.clear()
    sceneInflightRef.current.clear()
  }, [bookId])

  const getMood = useCallback(async (section: number, text: string, title: string):
    Promise<SectionMood | null> => {
    const contentHash = moodContextHash(text)
    const key = `${bookId}:${section}:${contentHash}`
    const cached = cacheRef.current.get(key)
    if (cached) return cached
    const inflight = inflightRef.current.get(key)
    if (inflight) return inflight
    const promise = (async (): Promise<SectionMood | null> => {
      try {
        let res = await getSectionMood(bookId, section, contentHash)
        if (!res.cached) {
          res = await classifySectionMood(bookId, section, text, title, contentHash)
        }
        if (!res.mood) return null
        const mood: SectionMood = {
          mood: res.mood as Mood,
          intensity: res.intensity ?? 0.5,
          source: res.source ?? 'local',
        }
        cacheRef.current.set(key, mood)
        return mood
      } catch (err) {
        console.warn('mood lookup failed', err)
        return null
      } finally {
        inflightRef.current.delete(key)
      }
    })()
    inflightRef.current.set(key, promise)
    return promise
  }, [bookId])

  const getSceneMood = useCallback(async (section: number, text: string, title: string):
    Promise<SectionMood | null> => {
    const contextHash = moodContextHash(text)
    const key = `${bookId}:${section}:${contextHash}`
    const cached = sceneCacheRef.current.get(key)
    if (cached) return cached
    const inflight = sceneInflightRef.current.get(key)
    if (inflight) return inflight
    const promise = (async (): Promise<SectionMood | null> => {
      try {
        let res = await getMoodContext(bookId, section, contextHash)
        if (!res.cached) {
          res = await classifyMoodContext(bookId, section, text, title, contextHash)
        }
        if (!res.mood) return null
        const mood: SectionMood = {
          mood: res.mood as Mood,
          intensity: res.intensity ?? 0.5,
          source: res.source ?? 'local',
        }
        sceneCacheRef.current.set(key, mood)
        return mood
      } catch (err) {
        console.warn('scene mood lookup failed', err)
        return null
      } finally {
        sceneInflightRef.current.delete(key)
      }
    })()
    sceneInflightRef.current.set(key, promise)
    return promise
  }, [bookId])

  // drop every in-memory mood — used after a server-side reclassify so the
  // next section load classifies afresh instead of returning stale entries
  const invalidate = useCallback(() => {
    cacheRef.current.clear()
    inflightRef.current.clear()
    sceneCacheRef.current.clear()
    sceneInflightRef.current.clear()
  }, [])

  return { getMood, getSceneMood, invalidate }
}
