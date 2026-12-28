import { useEffect, useState } from 'react'

export interface Platform {
  isMobile: boolean
  isAndroid: boolean
  isPortrait: boolean
}

/** live platform capabilities (Readest AppService, simplified) — the single
 *  source of truth for mobile-mode decisions across the app */
export function usePlatform(): Platform {
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 880px)').matches)
  const [isPortrait, setIsPortrait] = useState(
    () => window.matchMedia('(orientation: portrait)').matches,
  )
  const [isAndroid] = useState(() =>
    /android/i.test(navigator.userAgent),
  )

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 880px)')
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const mq = window.matchMedia('(orientation: portrait)')
    const onChange = (e: MediaQueryListEvent) => setIsPortrait(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  return { isMobile, isAndroid, isPortrait }
}
