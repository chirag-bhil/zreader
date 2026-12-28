import { useEffect, useState } from 'react'

/** Seconds left on a provider's retry window, ticking down to 0.
 *
 *  A rate limit is the one AI failure where waiting genuinely fixes it, so the
 *  UI can say "Retry in 12s" instead of offering a button that is guaranteed to
 *  fail. Returns 0 when there is no window. */
export function useRetryCountdown(seconds: number | null | undefined): number {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) {
      setLeft(0)
      return
    }
    setLeft(Math.ceil(seconds))
    const timer = window.setInterval(() => {
      setLeft(prev => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [seconds])
  return left
}
