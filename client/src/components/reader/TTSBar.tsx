import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Play, Pause, Crosshair, Minus, Plus, BookMarked, X, ChevronDown, ChevronUp, Theater } from 'lucide-react'
import type { TTSController } from '../../hooks/useTTS'

interface Props {
  tts: TTSController
  chapters: { label: string; index: number }[]
  currentSection: number | null
  theatreEnabled?: boolean
  /** null = still checking; false = no AI configured → toggle disabled */
  theatreAvailable?: boolean | null
  /** theatre is on but this chapter's map has no dialogue — say so instead
   *  of letting single-voice playback look like a bug */
  noDialogue?: boolean
  onToggleTheatre?: () => void
  speaker?: string | null
}

/* Readest-style TTS widget, rendered in a portal so nothing in the reader
 * (scrollers, transforms, zoom) can push it off-screen:
 * - collapsed: a mini-player pill with inline transport (play/pause, stop)
 *   showing the current sentence; tap the text to expand
 * - expanded: the full player sheet (bottom-anchored, capped height)
 *
 * The widget floats FIXED over the book — expanding or collapsing it never
 * re-paginates the reading content. */
export function TTSBar({ tts, chapters, currentSection, theatreEnabled, theatreAvailable = true, noDialogue, onToggleTheatre, speaker }: Props) {
  const [chaptersOpen, setChaptersOpen] = useState(false)
  const [pauseOpen, setPauseOpen] = useState(false)
  const [open, setOpen] = useState(true)
  const barRef = useRef<HTMLDivElement>(null)

  // publish the live bar height so other bottom-docked overlays (selection
  // toolbar, auto-scroll pill) can stack above it instead of colliding
  useLayoutEffect(() => {
    const el = barRef.current
    const apply = () => {
      const h = el?.getBoundingClientRect().height ?? 0
      document.documentElement.style.setProperty('--tts-bar-height', `${Math.round(h)}px`)
    }
    apply()
    const ro = new ResizeObserver(apply)
    if (el) ro.observe(el)
    return () => {
      ro.disconnect()
      document.documentElement.style.removeProperty('--tts-bar-height')
    }
  }, [open])

  const widget = open ? (
    <div ref={barRef} className={`tts-bar${tts.paused ? ' paused' : ''}`}>
      <div className="tts-header">
        <span className="tts-handle" aria-hidden />
        {onToggleTheatre && (
          <button
            className={`pill-btn tts-theatre${theatreEnabled ? ' active' : ''}${theatreAvailable === false ? ' tts-theatre-off' : ''}`}
            onClick={onToggleTheatre}
            disabled={theatreAvailable === false}
            title={theatreAvailable === false
              ? 'Theatre mode needs an AI connection — set one up in Settings → AI & Lookup'
              : theatreEnabled ? 'Theatre mode on — dialogue in character voices' : 'Theatre mode — read dialogue in character voices'}
            aria-pressed={theatreEnabled}
            aria-disabled={theatreAvailable === false}
            aria-label="Theatre mode"
          >
            <Theater size={16} />
          </button>
        )}
        {theatreEnabled && speaker && <span className="tts-speaker" title={`Speaking: ${speaker}`}>{speaker}</span>}
        {theatreEnabled && !speaker && noDialogue && (
          <span className="tts-nodialog" title="The AI found no spoken dialogue in this chapter — narrating in one voice">no dialogue in this chapter</span>
        )}
        <span className="tts-title">Reading aloud</span>
        <button className="pill-btn tts-collapse" onClick={() => setOpen(false)} title="Collapse to mini player" aria-label="Collapse TTS controls">
          <ChevronDown size={16} />
        </button>
      </div>
      <div className="tts-text" title={tts.text}>{tts.text}</div>
      <div className="tts-controls">
        <select
          className="tts-voice"
          value={tts.voice}
          onChange={e => tts.setVoice(e.target.value)}
          title="Voice"
        >
          {tts.voices.map(v => (
            <option key={v.id} value={v.id}>{v.name}</option>
          ))}
        </select>
        <button className="pill-btn" onClick={tts.prevSentence} title="Previous paragraph" aria-label="Previous paragraph"><ChevronLeft size={16} /></button>
        <button className="pill-btn tts-play" onClick={tts.togglePause} title={tts.paused ? 'Resume' : 'Pause'}>
          {tts.paused ? <Play size={15} /> : <Pause size={15} />}
        </button>
        <button className="pill-btn" onClick={tts.nextSentence} title="Next paragraph" aria-label="Next paragraph"><ChevronRight size={16} /></button>
        {tts.backVisible && (
          <button className="pill-btn tts-back" onClick={tts.backToLocation} title="Back to TTS position" aria-label="Back to TTS position">
            <Crosshair size={15} />
          </button>
        )}
        <div className="pill-sep" />
        <button className="pill-btn" onClick={() => tts.setRate(Math.max(50, tts.rate - 10))}
          disabled={tts.rate <= 50} title="Slower" aria-label="Slower"><Minus size={16} /></button>
        <span className="pill-speed">{tts.rate}%</span>
        <button className="pill-btn" onClick={() => tts.setRate(Math.min(200, tts.rate + 10))}
          disabled={tts.rate >= 200} title="Faster" aria-label="Faster"><Plus size={16} /></button>
        <button className={`pill-btn tts-pause-btn${pauseOpen ? ' active' : ''}`}
          onClick={() => setPauseOpen(v => !v)}
          title="Pause between sentences and paragraphs"
          aria-expanded={pauseOpen}
        >Pause</button>
        <button className={`pill-btn tts-chapters-btn${chaptersOpen ? ' active' : ''}`}
          onClick={() => setChaptersOpen(v => !v)}
          title="Read from a chapter"
          aria-expanded={chaptersOpen}
        ><BookMarked size={16} /></button>
        <button className="pill-btn tts-stop" onClick={tts.stop} title="Stop reading aloud" aria-label="Stop reading aloud"><X size={16} /></button>
      </div>
      {pauseOpen && (
        <div className="tts-gaps" onMouseDown={e => e.stopPropagation()}>
          <div className="tts-gaps-title">Breathing pauses</div>
          <label className="tts-gap">
            <span>Between sentences</span>
            <input type="range" min={0} max={0.6} step={0.05}
              value={tts.sentenceGap}
              onChange={e => tts.setSentenceGap(Number(e.target.value))} />
            <b>{tts.sentenceGap.toFixed(2)}s</b>
          </label>
          <label className="tts-gap">
            <span>Between paragraphs</span>
            <input type="range" min={0} max={0.8} step={0.05}
              value={tts.paragraphGap}
              onChange={e => tts.setParagraphGap(Number(e.target.value))} />
            <b>{tts.paragraphGap.toFixed(2)}s</b>
          </label>
          <p className="tts-gaps-note">Pauses shrink at faster speeds automatically.</p>
        </div>
      )}
      {chaptersOpen && (
        <div className="tts-chapters" onMouseDown={e => e.stopPropagation()}>
          <div className="tts-chapters-title">Chapters</div>
          {chapters.map((c, i) => (
            <button
              key={i}
              className={`tts-chapter${c.index === currentSection ? ' active' : ''}`}
              onClick={() => {
                setChaptersOpen(false)
                tts.startFromChapter(c.index)
              }}
              title={c.index === currentSection ? 'Current chapter' : `Read “${c.label}” from the start`}
            >
              <span className="tts-chapter-label">{c.label}</span>
              {c.index === currentSection && <span className="tts-chapter-now">now</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  ) : (
    <div ref={barRef} className={`tts-mini${tts.paused ? ' paused' : ''}`} role="status" aria-label="Reading aloud">
      <button className="tts-mini-play" onClick={tts.togglePause} title={tts.paused ? 'Resume' : 'Pause'} aria-label={tts.paused ? 'Resume' : 'Pause'}>
        {tts.paused ? <Play size={17} /> : <Pause size={17} />}
      </button>
      <button className="tts-mini-main" onClick={() => setOpen(true)} title="Open TTS controls" aria-label="Open TTS controls">
        {!tts.paused && (
          <span className="tts-eq" aria-hidden><i /><i /><i /></span>
        )}
        <span className="tts-mini-text">{tts.text || 'Reading aloud…'}</span>
        <ChevronUp size={15} className="tts-mini-expand" />
      </button>
      <button className="tts-mini-stop" onClick={tts.stop} title="Stop reading aloud" aria-label="Stop reading aloud"><X size={16} /></button>
    </div>
  )

  return createPortal(widget, document.body)
}
