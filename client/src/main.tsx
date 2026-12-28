import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import App from './App'
import './styles.css'
import { startOfflineSync } from './lib/offline'

// offline sync queue (progress + annotations) — flush on reconnect
startOfflineSync()

// PWA service worker (production only — dev is hot-reloaded anyway)
if (!import.meta.env.DEV && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').then(reg => {
      // a new worker took over (skipWaiting): surface "update available"
      // once — long-lived tabs would otherwise keep the old bundle forever.
      // A FIRST install also claims the page (sw.js skipWaiting +
      // clients.claim) and fires the same event — that is not an update,
      // so only announce when a worker already controlled this load
      const hadController = !!navigator.serviceWorker.controller
      let updateNotified = false
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (updateNotified || !hadController) return
        updateNotified = true
        window.dispatchEvent(new Event('zr:update-ready'))
      })
      // poll for updates in the background so stale tabs catch up
      const poll = () => { void reg.update().catch(() => {}) }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') poll()
      })
      window.setInterval(poll, 60 * 60 * 1000)
    }).catch(() => {})
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
