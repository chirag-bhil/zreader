import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Library, List, Search, NotebookPen, Settings, Plus, Rss, Archive, BarChart3, CornerDownLeft,
} from 'lucide-react'

export interface PaletteAction {
  id: string
  label: string
  icon: 'library' | 'list' | 'search' | 'pen' | 'settings' | 'plus' | 'rss' | 'archive' | 'chart'
  run: () => void
}

const ICONS = {
  library: Library,
  list: List,
  search: Search,
  pen: NotebookPen,
  settings: Settings,
  plus: Plus,
  rss: Rss,
  archive: Archive,
  chart: BarChart3,
}

interface Props {
  actions: PaletteAction[]
  onClose: () => void
}

export function CommandPalette({ actions, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim()
    const list = q ? actions.filter(a => a.label.toLowerCase().includes(q)) : actions
    return list
  }, [actions, query])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => setIndex(0), [query])

  const pick = (action: PaletteAction | undefined) => {
    if (!action) return
    onClose()
    action.run()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setIndex(i => Math.min(i + 1, filtered.length - 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setIndex(i => Math.max(i - 1, 0))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        pick(filtered[index])
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={e => e.stopPropagation()}>
        <div className="palette-input-row">
          <Search size={16} className="palette-search-ico" />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder="Type a command…  (Ctrl+K to toggle)"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        <ul className="palette-list">
          {filtered.map((a, i) => {
            const Ico = ICONS[a.icon]
            return (
              <li key={a.id}>
                <button
                  className={`palette-item${i === index ? ' active' : ''}`}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => pick(a)}
                >
                  <span className="palette-item-ico"><Ico size={15} /></span>
                  <span className="palette-item-label">{a.label}</span>
                  <span className="palette-item-enter"><CornerDownLeft size={12} /></span>
                </button>
              </li>
            )
          })}
          {filtered.length === 0 && (
            <li className="palette-empty">No matching commands</li>
          )}
        </ul>
      </div>
    </div>
  )
}
