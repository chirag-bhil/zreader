import { AlertTriangle, BookOpen, MessageCircleQuestion, Users, X } from 'lucide-react'
import { usePopupPosition } from '../../lib/popupPosition'
import type { BookCharacter } from '../../api'

interface Props {
  x: number
  y: number
  character: BookCharacter
  chapterLabel: (sectionIndex: number) => string
  onJumpToAppearance: (sectionIndex: number) => void
  onAskAbout: (character: BookCharacter) => void
  onClose: () => void
}

const avatarHue = (name: string): number => {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0
  return Math.abs(hash) % 360
}

/** "who is this?" card shown when a tapped word matches a tracked character */
export function CharacterPopup({
  x, y, character, chapterLabel, onJumpToAppearance, onAskAbout, onClose,
}: Props) {
  const { ref, style } = usePopupPosition(x, y, `character-${character.id}`)
  const first = character.firstSection
  const appearances = character.appearances.filter(a => a.section_index !== first)
  return (
    <div
      ref={ref}
      className="character-pop"
      style={{ left: style.left, top: style.top, transform: style.transform, visibility: style.visibility }}
      role="dialog"
      aria-label={`Character: ${character.name}`}
    >
      <header className="character-pop-head">
        <span className="character-pop-avatar" style={{ background: `hsl(${avatarHue(character.name)} 45% 42%)` }}>
          {character.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="character-pop-name">{character.name}</span>
        <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close character card"><X size={14} /></button>
      </header>
      {character.aliases.length > 0 && (
        <p className="character-pop-aliases">{character.aliases.join(' · ')}</p>
      )}
      <p className="character-pop-desc">
        {character.description || 'No description extracted yet — run the cast extraction from the Characters tab.'}
      </p>
      <p className="character-pop-meta">
        <Users size={11} />
        {first != null
          ? `First seen in ${chapterLabel(first)}`
          : 'Appearances not mapped yet'}
        {appearances.length > 0 && ` · ${appearances.length} more chapter${appearances.length === 1 ? '' : 's'}`}
      </p>
      <div className="character-pop-actions">
        <button className="chip" onClick={() => onAskAbout(character)} title="Ask the AI assistant about this character">
          <MessageCircleQuestion size={12} /> Ask AI
        </button>
        {first != null && (
          <button className="chip" onClick={() => onJumpToAppearance(first)} title="Jump to their first appearance">
            <BookOpen size={12} /> First appearance
          </button>
        )}
      </div>
      {!character.description && (
        <p className="character-pop-note">
          <AlertTriangle size={11} /> Extract the cast to fill in details.
        </p>
      )}
    </div>
  )
}
