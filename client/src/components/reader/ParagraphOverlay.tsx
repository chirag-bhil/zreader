import { useEffect } from 'react'
import { ChevronLeft, ChevronRight, Play, Volume2, X } from 'lucide-react'
import type { TTSBlock } from '../../lib/tts'

interface Props {
  label: string
  block: TTSBlock
  pos: { block: number; total: number }
  paused: boolean
  onPrev: () => void
  onNext: () => void
  onTogglePause: () => void
  onExit: () => void
}

// paragraph presentation mode: one paragraph on screen at a time, with
// prev/next navigation and optional TTS read-aloud of the current paragraph
export function ParagraphOverlay({
  label, block, pos, paused,
  onPrev, onNext, onTogglePause, onExit,
}: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onExit()
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        e.stopPropagation()
        onPrev()
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        onNext()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onPrev, onNext, onExit])

  return (
    <div className="para-overlay" onMouseDown={onExit}>
      <div className="para-stage" onMouseDown={e => e.stopPropagation()}>
        <div className="para-progress">
          {label} · paragraph {pos.block + 1} / {pos.total}
        </div>
        <p className="para-text">{block.sentences.map(s => s.text).join(' ')}</p>
        <div className="para-controls">
          <button className="pill-btn" onClick={onPrev} title="Previous paragraph (←)" aria-label="Previous paragraph"><ChevronLeft size={16} /></button>
          <button className="pill-btn rsvp-play" onClick={onTogglePause} title={paused ? 'Resume reading' : 'Read this paragraph aloud'}>
            {paused ? <Play size={15} /> : <Volume2 size={15} />}
          </button>
          <button className="pill-btn" onClick={onNext} title="Next paragraph (→)" aria-label="Next paragraph"><ChevronRight size={16} /></button>
          <div className="pill-sep" />
          <button className="pill-btn rsvp-exit" onClick={onExit} title="Exit (Esc)" aria-label="Exit"><X size={16} /></button>
        </div>
      </div>
    </div>
  )
}
