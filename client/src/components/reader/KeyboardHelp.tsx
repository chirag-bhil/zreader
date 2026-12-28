import { X } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { BottomSheet } from '../BottomSheet'

interface Props {
  onClose: () => void
}

const rows: [string, string][] = [
  ['← / →', 'Previous / next page'],
  ['Mouse wheel', 'Previous / next page'],
  ['Space', 'Pause / resume reading aloud (TTS)'],
  ['B', 'Bookmark current page (toggle)'],
  ['A', 'Auto-scroll on / off'],
  ['Ctrl+F', 'Search in book'],
  ['Ctrl+K', 'Command palette'],
  ['?', 'Show this help'],
  ['Esc', 'Close panel / popup / menu'],
  ['Click (tap zones)', 'Page turns, TOC, settings, menu'],
]

export function KeyboardHelp({ onClose }: Props) {
  const isMobile = useIsMobile()
  const panel = (
    <aside className="settings-panel settings-panel-sheet help-panel" onMouseDown={e => e.stopPropagation()}>
      <header className="settings-header">
        <h3>Keyboard shortcuts</h3>
        <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
      </header>
      <div className="help-list">
        {rows.map(([key, desc]) => (
          <div className="help-row" key={key}>
            <kbd>{key}</kbd>
            <span>{desc}</span>
            </div>
          ))}
        </div>
        <p className="theme-note">Tap-zone actions depend on the Tap zones setting in Layout.</p>
      </aside>
  )

  return isMobile ? (
    <BottomSheet open onClose={onClose} snapHeight={0.8}>
      {panel}
    </BottomSheet>
  ) : (
    <div className="settings-backdrop" onMouseDown={onClose}>
      {panel}
    </div>
  )
}
