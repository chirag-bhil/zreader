import { useCallback, useEffect, useState } from 'react'

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/**
 * PWA install affordance: captures the browser's beforeinstallprompt so we
 * can offer an in-app "Install app" button (Android Chrome etc.), and
 * detects iOS Safari standalone mode (which has no prompt — the user must
 * use Share → Add to Home Screen).
 */
export function useInstallPrompt() {
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null)
  const [isStandalone, setIsStandalone] = useState(
    () => window.matchMedia('(display-mode: standalone)').matches,
  )

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault()
      setDeferred(e as InstallPromptEvent)
    }
    const onInstalled = () => setDeferred(null)
    const onDisplay = () => setIsStandalone(window.matchMedia('(display-mode: standalone)').matches)
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    window.addEventListener('appinstalled', onDisplay)
    window.matchMedia('(display-mode: standalone)').addEventListener('change', onDisplay)
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
      window.removeEventListener('appinstalled', onDisplay)
      window.matchMedia('(display-mode: standalone)').removeEventListener('change', onDisplay)
    }
  }, [])

  const promptInstall = useCallback(async () => {
    if (!deferred) return false
    await deferred.prompt()
    const { outcome } = await deferred.userChoice
    if (outcome === 'accepted') setDeferred(null)
    return outcome === 'accepted'
  }, [deferred])

  return { canInstall: !!deferred, isStandalone, promptInstall }
}
