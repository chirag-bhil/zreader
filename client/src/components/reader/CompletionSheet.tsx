import { useState } from 'react'
import { Trophy, Clock, CalendarDays, Highlighter, ArrowRight, X } from 'lucide-react'
import { useEscapeToClose } from '../../lib/useEscapeToClose'
import type { CompletionInfo } from '../../api'

interface Props {
  info: CompletionInfo
  title: string
  author: string | null
  series: string | null
  onClose: () => void
  /** sets the book's status to 'completed' — nothing else; the book itself
   *  never goes anywhere */
  onMarkFinished: () => void
  /** jump back to page one for a re-read (position was at the end anyway) */
  onRestart: () => void
  /** open the next volume; absent when the reader cannot open books */
  onStartNext: (() => void) | null
}

const fmt = (s: number): string => {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  if (s > 0 && m === 0) return '<1m'
  return `${m}m`
}

/** The finish-line moment, shown once per book the first time the reader
 *  reaches the end. Purely celebratory — every action keeps the book in the
 *  library with its highlights and notes untouched. */
export function CompletionSheet({
  info, title, author, series, onClose, onMarkFinished, onRestart, onStartNext,
}: Props) {
  useEscapeToClose(onClose)
  const [marking, setMarking] = useState(false)
  const next = info.nextInSeries

  const mark = () => {
    setMarking(true)
    onMarkFinished()
  }

  return (
    <div className="dialog-backdrop completion-backdrop" onMouseDown={onClose}>
      <div
        className="completion-card"
        role="dialog"
        aria-modal="true"
        aria-label="Book finished"
        onMouseDown={e => e.stopPropagation()}
      >
        <button className="modal-close completion-close" onClick={onClose} title="Close" aria-label="Close">
          <X size={16} />
        </button>

        <div className="completion-hero">
          <span className="completion-trophy"><Trophy size={22} /></span>
          <h2>You finished it</h2>
          <p className="completion-title" title={title}>{title}</p>
          {author && <p className="completion-author">{author}</p>}
        </div>

        <div className="completion-stats">
          <div className="completion-stat">
            <Clock size={14} />
            <b>{fmt(info.totalSeconds)}</b>
            <span>reading time</span>
          </div>
          <div className="completion-stat">
            <CalendarDays size={14} />
            <b>{info.activeDays}</b>
            <span>{info.activeDays === 1 ? 'day' : 'days'}</span>
          </div>
          <div className="completion-stat">
            <Highlighter size={14} />
            <b>{info.highlights}</b>
            <span>{info.highlights === 1 ? 'highlight' : 'highlights'}</span>
          </div>
        </div>

        {next && (
          <div className="completion-next">
            {next.coverUrl
              ? <img src={next.coverUrl} alt="" className="completion-next-cover" />
              : <span className="completion-next-cover completion-next-cover-empty"><BookIcon /></span>}
            <div className="completion-next-info">
              <span className="completion-next-label">
                Up next{series ? ` in ${series}` : ''}
                {next.seriesIndex != null ? ` · #${next.seriesIndex}` : ''}
              </span>
              <span className="completion-next-title" title={next.title}>{next.title}</span>
              {next.author && <span className="completion-next-author">{next.author}</span>}
            </div>
            {onStartNext && (
              <button className="btn completion-next-btn" onClick={onStartNext}>
                Start it <ArrowRight size={13} />
              </button>
            )}
          </div>
        )}

        <div className="completion-actions">
          <button className="btn primary" onClick={mark} disabled={marking}>
            Mark as finished
          </button>
          <button className="btn" onClick={onClose}>Keep reading</button>
        </div>
        <button className="completion-restart" onClick={onRestart}>
          Start from the beginning
        </button>
        <p className="completion-note">
          It stays right here in your library — re-read it anytime;
          your highlights and notes are untouched.
        </p>
      </div>
    </div>
  )
}

function BookIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  )
}
