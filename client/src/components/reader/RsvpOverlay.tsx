import { useEffect } from 'react'
import { Zap, Circle, Square, SkipBack, ChevronLeft, ChevronRight, Play, Pause, Minus, Plus, Volume2, VolumeX, X } from 'lucide-react'

interface RsvpViewState {
  word: string | null
  sentence: string | null
  pos: { sentence: number; total: number } | null
  label: string
}

interface StartDialogProps {
  hasSelection: boolean
  wpm: number
  speakOn: boolean
  onWpmChange: (wpm: number) => void
  onSpeakChange: (speak: boolean) => void
  onStart: (start: 'current' | 'selection' | 'beginning') => void
  onClose: () => void
}

export function RsvpStartDialog({
  hasSelection, wpm, speakOn,
  onWpmChange, onSpeakChange, onStart, onClose,
}: StartDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const options = [
    { id: 'current' as const, icon: Circle, label: 'From current page', desc: 'Start right where you are' },
    { id: 'selection' as const, icon: Square, label: 'From selected text', desc: 'Read the passage you selected', disabled: !hasSelection },
    { id: 'beginning' as const, icon: SkipBack, label: 'From the beginning', desc: 'Restart the book' },
  ]

  return (
    <div className="modal-backdrop rsvp-start-backdrop" onMouseDown={onClose}>
      <div className="rsvp-start" role="dialog" aria-modal="true" aria-label="RSVP speed reading" onMouseDown={e => e.stopPropagation()}>
        <header className="aids-header">
          <span className="aids-title"><Zap size={15} /> RSVP speed reading</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="rsvp-start-body">
          <div className="rsvp-start-options">
            {options.map(o => (
              <button
                key={o.id}
                className="rsvp-start-option"
                disabled={o.disabled}
                onClick={() => onStart(o.id)}
              >
                <span className="rsvp-start-ico">{(() => { const Ico = o.icon; return <Ico size={18} strokeWidth={1.8} /> })()}</span>
                <span className="rsvp-start-txt">
                  <span className="rsvp-start-label">{o.label}</span>
                  <span className="rsvp-start-desc">{o.desc}</span>
                </span>
              </button>
            ))}
          </div>
          <label className="proof-label">Speed — {wpm} WPM</label>
          <input
            className="rsvp-slider"
            type="range" min={100} max={800} step={10}
            value={wpm}
            onChange={e => onWpmChange(Number(e.target.value))}
          />
          <div className="rsvp-chips">
            {[200, 300, 400, 600].map(v => (
              <button key={v} className={`chip${wpm === v ? ' active' : ''}`} onClick={() => onWpmChange(v)}>
                {v}
              </button>
            ))}
          </div>
          <div className="proof-options proof-scope">
            <span className="proof-scope-label">Speak each word aloud</span>
            <div className="segmented proof-seg">
              <button className={speakOn ? 'active' : ''} onClick={() => onSpeakChange(true)}>On</button>
              <button className={!speakOn ? 'active' : ''} onClick={() => onSpeakChange(false)}>Off</button>
            </div>
          </div>
          <p className="theme-note">
            {speakOn
              ? 'Words are spoken with the Edge TTS voice and shown at the same time — the audio clock keeps them perfectly in sync.'
              : 'Words advance at a fixed pace; ideal for pure speed reading.'}
          </p>
        </div>
      </div>
    </div>
  )
}

interface OverlayProps {
  state: RsvpViewState
  speakOn: boolean
  paused: boolean
  ttsRate: number
  wpm: number
  onPauseToggle: () => void
  onPrev: () => void
  onNext: () => void
  onSpeedDown: () => void
  onSpeedUp: () => void
  onExit: () => void
}

// full-screen RSVP reader: one word at a time with the current sentence
// below; capture-phase keys so the reader's page-turn shortcuts never fire
export function RsvpOverlay({
  state, speakOn, paused, ttsRate, wpm,
  onPauseToggle, onPrev, onNext, onSpeedDown, onSpeedUp, onExit,
}: OverlayProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        onPauseToggle()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onExit()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        onPrev()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        e.stopPropagation()
        onNext()
      } else if (e.key === '-') {
        e.preventDefault()
        e.stopPropagation()
        onSpeedDown()
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        e.stopPropagation()
        onSpeedUp()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onPauseToggle, onPrev, onNext, onSpeedDown, onSpeedUp, onExit])

  const speedLabel = speakOn ? `${ttsRate}% rate` : `${wpm} WPM`

  return (
    <div className="rsvp-overlay" onMouseDown={onExit}>
      <div className="rsvp-stage" onMouseDown={e => e.stopPropagation()}>
        <div className="rsvp-progress" title={state.label}>
          {state.label} · {state.pos ? `${state.pos.sentence + 1} / ${state.pos.total} sentences` : '…'}
        </div>
        <div className="rsvp-word" key={state.word ?? ''}>
          {state.word ?? '…'}
        </div>
        {state.sentence && (
          <div className="rsvp-sentence">{state.sentence}</div>
        )}
        <div className="rsvp-controls">
          <button className="pill-btn" onClick={onPrev} title="Previous (←)" aria-label="Previous"><ChevronLeft size={16} /></button>
          <button className="pill-btn rsvp-play" onClick={onPauseToggle} title={paused ? 'Resume (Space)' : 'Pause (Space)'}>
            {paused ? <Play size={15} /> : <Pause size={15} />}
          </button>
          <button className="pill-btn" onClick={onNext} title="Next (→)" aria-label="Next"><ChevronRight size={16} /></button>
          <div className="pill-sep" />
          <button className="pill-btn" onClick={onSpeedDown} title="Slower (−)" aria-label="Slower"><Minus size={15} /></button>
          <span className="pill-speed rsvp-speed">{speedLabel}</span>
          <button className="pill-btn" onClick={onSpeedUp} title="Faster (+)" aria-label="Faster"><Plus size={15} /></button>
          <div className="pill-sep" />
          <span className="rsvp-speak-tag" title={speakOn ? 'Words are spoken aloud' : 'Silent mode'}>
            {speakOn ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </span>
          <button className="pill-btn rsvp-exit" onClick={onExit} title="Exit (Esc)" aria-label="Exit"><X size={16} /></button>
        </div>
      </div>
    </div>
  )
}
