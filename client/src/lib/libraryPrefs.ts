import { useCallback, useSyncExternalStore } from 'react'

/** Library-wide UI preferences that live OUTSIDE the reader settings blob
 *  (same family as the zr:* keys useLibrary persists). Module-level store so
 *  the library view AND the settings drawer can share one live value.
 *  Reads are lenient per the never-break rule: any junk falls back to the
 *  default, and the default is the classic view — the enhanced one is
 *  strictly opt-in. */

const ENHANCED_KEY = 'zr:enhanced'

const readEnhanced = (): boolean => {
  try {
    const raw = localStorage.getItem(ENHANCED_KEY)
    if (raw == null) return false
    return JSON.parse(raw) === true
  } catch {
    return false
  }
}

let enhanced = readEnhanced()
const listeners = new Set<() => void>()

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

export const setEnhancedLibrary = (value: boolean) => {
  enhanced = value
  try { localStorage.setItem(ENHANCED_KEY, JSON.stringify(value)) } catch { /* ignore */ }
  listeners.forEach(l => l())
}

/** [enhanced, setEnhanced] — live across every mounted consumer. */
export function useEnhancedLibrary(): [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => enhanced)
  const set = useCallback((v: boolean) => setEnhancedLibrary(v), [])
  return [value, set]
}
