import { useEffect } from 'react'

/** Close a modal/dialog on Escape. Library dialogs are reachable from the
 *  header, the ⋯ sheet and the mobile tab bar, so without this a keyboard user
 *  can open one and be trapped: only the backdrop click and the close button
 *  got them out. */
export function useEscapeToClose(onClose: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, enabled])
}
