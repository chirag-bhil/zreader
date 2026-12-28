import { useCallback, useEffect, useState } from 'react'

/* The reader's spoiler policy for one book.
 *
 * It decides what the assistant may reach: spoiler-free, the book tools stop
 * at the reader's position; allowed, they reach every section. Two panels
 * show it (the chat and the cast tracker), so it lives in ONE place — a
 * shared hook — instead of two copies of the same localStorage key that
 * disagree with each other.
 */

const storageKey = (bookId: string): string => `zr:ai-spoilers:${bookId}`
const CHANGE_EVENT = 'zr:ai-spoilers-changed'

/** the stored policy, or false when nothing is stored */
export const readAiSpoilers = (bookId: string): boolean => {
  try {
    return localStorage.getItem(storageKey(bookId)) === '1'
  } catch {
    return false
  }
}

/** store the policy and tell every other panel about it */
export const writeAiSpoilers = (bookId: string, allowed: boolean): void => {
  try { localStorage.setItem(storageKey(bookId), allowed ? '1' : '0') } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { bookId } }))
}

/** listen for the policy changing — in this window or another one */
export const subscribeAiSpoilers = (_bookId: string, onChange: () => void): (() => void) => {
  const onEvent = () => onChange()
  window.addEventListener(CHANGE_EVENT, onEvent)
  // another tab changed it
  window.addEventListener('storage', onEvent)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onEvent)
    window.removeEventListener('storage', onEvent)
  }
}

/** The label the reader sees — it must say what the assistant can REACH. */
export const spoilerModeLabel = (allowed: boolean): string =>
  allowed ? 'Full book' : 'Spoiler-free'

/** The explanation behind the control. */
export const spoilerModeTitle = (allowed: boolean): string =>
  allowed
    ? 'The assistant can read every chapter of this book, including the ones you have not reached. Click to keep its answers spoiler-free.'
    : 'The assistant only reads up to where you are. Click to let it read the whole book (spoilers allowed).'

export function useAiSpoilers(bookId: string): [boolean, (next: boolean) => void] {
  const [allowed, setAllowed] = useState(() => readAiSpoilers(bookId))

  useEffect(() => { setAllowed(readAiSpoilers(bookId)) }, [bookId])

  useEffect(() => subscribeAiSpoilers(bookId, () => setAllowed(readAiSpoilers(bookId))), [bookId])

  const set = useCallback((next: boolean) => {
    setAllowed(next)
    writeAiSpoilers(bookId, next)
  }, [bookId])

  return [allowed, set]
}
