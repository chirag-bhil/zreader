import * as CFI from 'foliate-js/epubcfi.js'

const unwrapCfi = (cfi: string): string => {
  const match = cfi.match(/^epubcfi\((.+)\)$/)
  return match ? match[1]! : cfi
}

export function isCfiInLocation(cfi: string, location: string | null | undefined): boolean {
  if (!cfi || !location) return false
  if (cfi === location) return true
  if (unwrapCfi(cfi).startsWith(unwrapCfi(location))) return true

  try {
    const start = CFI.collapse(location)
    const end = CFI.collapse(location, true)
    return CFI.compare(cfi, start) >= 0 && CFI.compare(cfi, end) <= 0
  } catch (err) {
    // range/malformed locations can make foliate's collapse throw — treat
    // them as no-match rather than crashing the caller
    console.warn('Failed to compare CFIs', { cfi, location, error: err })
    return false
  }
}

export function createCfiLocationMatcher(
  location: string | null | undefined,
): (cfi: string) => boolean {
  if (!location) return () => false
  const unwrappedLocation = unwrapCfi(location)
  let start: string | null = null
  let end: string | null = null
  try {
    start = CFI.collapse(location)
    end = CFI.collapse(location, true)
  } catch (err) {
    console.warn('Failed to collapse CFI', { location, error: err })
  }
  return (cfi: string) => {
    if (!cfi) return false
    if (cfi === location) return true
    if (unwrapCfi(cfi).startsWith(unwrappedLocation)) return true
    if (start == null || end == null) return false
    try {
      return CFI.compare(cfi, start) >= 0 && CFI.compare(cfi, end) <= 0
    } catch (err) {
      return false
    }
  }
}