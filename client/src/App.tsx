import { useCallback, useEffect, useRef, useState } from 'react'
import { LibraryView } from './components/LibraryView'
import { DiscoverView } from './components/DiscoverView'
import { ReaderView } from './components/ReaderView'
import { SettingsDrawer } from './components/SettingsDrawer'
import { CommandPalette, type PaletteAction } from './components/CommandPalette'
import { getBook, listBooks } from './api'
import { useFonts } from './hooks/useFonts'
import { handleBack } from './lib/backStack'
import {
  applyAppTheme,
  isDarkMode,
  saveSettings,
  usePrefersDark,
  useReaderSettings,
} from './settings'
import type { Book } from './types'

export default function App() {
  const [active, setActive] = useState<Book | null>(null)
  const [discover, setDiscover] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const fonts = useFonts()
  // a backup restore swaps the whole data dir — the App-level font list must
  // follow, and the settings blob may reference fonts that no longer exist
  useEffect(() => {
    const onRestored = () => void fonts.refresh()
    window.addEventListener('zr:restored', onRestored)
    return () => window.removeEventListener('zr:restored', onRestored)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [recents, setRecents] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('zr:recent') ?? '[]') as unknown
      return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string').slice(0, 12) : []
    } catch {
      return []
    }
  })
  const { settings, setSettings } = useReaderSettings()
  const prefersDark = usePrefersDark()
  const isDark = isDarkMode(settings.themeMode, prefersDark)
  const [toast, setToast] = useState<{ msg: string; ok: boolean; action?: () => void } | null>(null)

  // return from the PWA share-target redirect (/api/share-upload ->
  // /?share=ok|error) — strip the param and surface the result
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const share = params.get('share')
    if (!share) return
    history.replaceState(null, '', location.pathname)
    if (share === 'ok') setToast({ msg: 'Book imported from share', ok: true })
    else setToast({ msg: `Import failed: ${params.get('msg') ?? 'unsupported file'}`, ok: false })
  }, [])

  // a new service worker took over after a deploy — offer an immediate
  // reload instead of silently serving the old bundle
  useEffect(() => {
    const onUpdate = () => {
      setToast({
        msg: 'Update available — tap to reload',
        ok: true,
        action: () => window.location.reload(),
      })
    }
    window.addEventListener('zr:update-ready', onUpdate)
    return () => window.removeEventListener('zr:update-ready', onUpdate)
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 4000)
    return () => window.clearTimeout(t)
  }, [toast])

  const openBook = useCallback((book: Book) => {
    setActive(book)
    // push a history entry so Android's hardware back (and browser back)
    // returns to the library instead of closing the app
    history.pushState({ zr: 'reader' }, '')
    setRecents(prev => {
      const next = [book.id, ...prev.filter(id => id !== book.id)].slice(0, 12)
      try {
        localStorage.setItem('zr:recent', JSON.stringify(next))
      } catch { /* ignore */ }
      return next
    })
  }, [])

  // resume where you left off: with the setting on, launch goes straight
  // into the most recently read book (never-opened books don't count).
  // Must read the URL before the share effect strips ?share, and deep
  // links (?open) keep their own behavior.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.has('open') || params.has('share')) return
    if (!settings.resumeLastBook) return
    let cancelled = false
    void listBooks().then(books => {
      if (cancelled) return
      const last = [...books]
        .filter(b => (b.updated_at || 0) > 0)
        .sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0]
      if (last) {
        openBook(last)
        setToast({ msg: `Continuing “${last.title}”`, ok: true })
      }
    }).catch(() => {})
    return () => { cancelled = true }
    // mount-only: the launch decision must not re-fire when settings change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openBook])

  useEffect(() => saveSettings(settings), [settings])

  useEffect(() => {
    document.documentElement.dataset.theme = `${settings.theme}-${isDark ? 'dark' : 'light'}`
    applyAppTheme(settings.theme, isDark, settings.customThemes)
    // keep the mobile status-bar color in sync with the theme
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
      meta.setAttribute('content', bg || '#17181a')
    }
  }, [settings.theme, isDark, settings.customThemes])

  // hardware/browser back: overlays/dialogs consume it first (back-chain),
  // otherwise leave the reader for the library
  const activeRef = useRef(active)
  useEffect(() => { activeRef.current = active }, [active])
  useEffect(() => {
    const onPop = () => {
      if (handleBack()) {
        // a handler consumed the back — keep ONE reader entry so the next
        // back closes the next overlay instead of leaving the app;
        // replaceState (not pushState) so the stack can't grow per dismissal
        if (discover) history.pushState({ zr: 'discover' }, '')
        else if (activeRef.current) history.replaceState({ zr: 'reader' }, '')
        return
      }
      setDiscover(history.state?.zr === 'discover')
      setActive(null)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [discover])

  // deep link ?open=<bookId> — opens the book (share links)
  useEffect(() => {
    const openId = new URLSearchParams(location.search).get('open')
    if (openId) {
      void getBook(openId).then(openBook).catch(() => {})
      history.replaceState(null, '', location.pathname)
    }
  }, [openBook])

  // command palette (Ctrl+K / Cmd+K) works in both screens
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const paletteActions: PaletteAction[] = active ? [
    { id: 'exit', label: 'Back to library', icon: 'library', run: () => setActive(null) },
    { id: 'toc', label: 'Open table of contents', icon: 'list', run: () => document.dispatchEvent(new CustomEvent('zr:sidebar', { detail: 'toc' })) },
    { id: 'search', label: 'Search in book', icon: 'search', run: () => document.dispatchEvent(new CustomEvent('zr:sidebar', { detail: 'search' })) },
    { id: 'notes', label: 'Notes & highlights', icon: 'pen', run: () => document.dispatchEvent(new CustomEvent('zr:sidebar', { detail: 'notes' })) },
    { id: 'settings', label: 'Reading settings', icon: 'settings', run: () => document.dispatchEvent(new CustomEvent('zr:settings')) },
  ] : discover ? [
    { id: 'exit', label: 'Back to my library', icon: 'library', run: () => history.back() },
  ] : [
    { id: 'discover', label: 'Discover books', icon: 'search', run: () => { history.pushState({ zr: 'discover' }, ''); setDiscover(true) } },
    { id: 'add', label: 'Add a book (EPUB or TXT)', icon: 'plus', run: () => document.dispatchEvent(new CustomEvent('zr:addbook')) },
    { id: 'opds', label: 'Browse an OPDS catalog', icon: 'rss', run: () => document.dispatchEvent(new CustomEvent('zr:opds')) },
    { id: 'backup', label: 'Backup & restore', icon: 'archive', run: () => document.dispatchEvent(new CustomEvent('zr:backup')) },
    { id: 'stats', label: 'Reading stats', icon: 'chart', run: () => document.dispatchEvent(new CustomEvent('zr:stats')) },
    { id: 'settings', label: 'Settings (incl. AI)', icon: 'settings', run: () => setSettingsOpen(true) },
  ]

  return (
    <div className="app">
      {active
        ? (
          <ReaderView
            key={active.id}
            book={active}
            settings={settings}
            onSettingsChange={setSettings}
            onExit={() => setActive(null)}
            onOpenBook={openBook}
          />
        )
        : discover ? <DiscoverView onBack={() => history.back()} /> : <LibraryView onDiscover={() => { history.pushState({ zr: 'discover' }, ''); setDiscover(true) }} onOpen={openBook} recents={recents} onOpenSettings={() => setSettingsOpen(true)} onCloseSettings={() => setSettingsOpen(false)} settingsOpen={settingsOpen} />}
      {settingsOpen && (
        <SettingsDrawer
          settings={settings}
          fonts={fonts.fonts}
          onUploadFont={file => void fonts.upload(file)}
          onDeleteFont={id => void fonts.remove(id)}
          onChange={setSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          actions={paletteActions}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {toast && (
        <div className={`app-toast${toast.ok ? ' ok' : ' err'}${toast.action ? ' actionable' : ''}`}
          role="status"
          tabIndex={toast.action ? 0 : undefined}
          onClick={() => { toast.action?.() }}
          onKeyDown={toast.action
            ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toast.action?.() } }
            : undefined}>
          {toast.msg}
        </div>
      )}
    </div>
  )
}
