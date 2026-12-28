import { haptic } from '../../lib/haptics'
import { List, NotebookPen, SlidersHorizontal, Gauge, MoreHorizontal, Sparkles } from 'lucide-react'

export type ReaderPanelId = 'appearance' | 'progress' | 'more'

type TabId = ReaderPanelId | 'contents' | 'notes' | 'assistant'

interface Props {
  activePanel: ReaderPanelId | null
  assistantActive: boolean
  showAssistant?: boolean
  onPanel: (p: ReaderPanelId | null) => void
  onContents: () => void
  onNotes: () => void
  onAssistant: () => void
}

const TABS: { id: TabId; icon: typeof List; label: string }[] = [
  { id: 'contents', icon: List, label: 'Contents' },
  { id: 'notes', icon: NotebookPen, label: 'Notes' },
  { id: 'assistant', icon: Sparkles, label: 'AI' },
  { id: 'appearance', icon: SlidersHorizontal, label: 'Appearance' },
  { id: 'progress', icon: Gauge, label: 'Progress' },
  { id: 'more', icon: MoreHorizontal, label: 'More' },
]

/**
 * Mobile reader bottom tab bar (Readest NavigationBar port). Contents/Notes
 * open the sidebar; Appearance/Progress/More open slide-up panels.
 */
export function MobileReaderBar({ activePanel, assistantActive, showAssistant = true, onPanel, onContents, onNotes, onAssistant }: Props) {
  return (
    <nav className="mobile-reader-bar" aria-label="Reader tools">
      {TABS.filter(t => t.id !== 'assistant' || showAssistant).map(t => {
        const Ico = t.icon
        const active = t.id === 'assistant' ? assistantActive : activePanel === t.id
        return (
          <button
            key={t.id}
            className={`mobile-reader-tab${active ? ' active' : ''}`}
            onClick={() => {
              haptic(6)
              if (t.id === 'contents') onContents()
              else if (t.id === 'notes') onNotes()
              else if (t.id === 'assistant') onAssistant()
              else onPanel(activePanel === t.id ? null : t.id)
            }}
            aria-label={t.id === 'assistant' ? 'Open AI assistant' : t.label}
            aria-pressed={active}
          >
            <Ico size={19} strokeWidth={1.9} />
            <span>{t.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
