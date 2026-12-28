import { useEffect, useMemo, useState } from 'react'
import { X, Flame, BookOpen, Clock, TrendingUp } from 'lucide-react'
import { getStats, type ReadingStats } from '../api'
import { useEscapeToClose } from '../lib/useEscapeToClose'
import type { Book } from '../types'

interface Props {
  books: Book[]
  onClose: () => void
}

type Range = 7 | 30

const fmt = (s: number): string => {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  if (s > 0 && m === 0) return '<1m'
  return `${m}m`
}

const DAY_LABEL = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

const localDay = (day: string): Date => new Date(day + 'T00:00:00')

const fmtDay = (day: string): string =>
  localDay(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

const fmtWeekday = (day: string): string =>
  localDay(day).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })

export function StatsDialog({ books, onClose }: Props) {
  useEscapeToClose(onClose)
  const [stats, setStats] = useState<ReadingStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [range, setRange] = useState<Range>(7)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)

  useEffect(() => {
    getStats(new Date().getTimezoneOffset())
      .then(setStats)
      .catch(err => setError(err instanceof Error ? err.message : 'Could not load stats'))
  }, [])

  const booksById = useMemo(() => new Map(books.map(b => [b.id, b])), [books])
  const titleOf = (id: string) => booksById.get(id)?.title ?? 'Unknown book'

  // last30 always ends today, so both ranges are a suffix of the same series
  const days = useMemo(
    () => stats ? (range === 7 ? stats.last30.slice(-7) : stats.last30) : [],
    [stats, range],
  )
  const maxDay = Math.max(1, ...days.map(d => d.seconds))
  const rangeSeconds = days.reduce((sum, d) => sum + d.seconds, 0)
  const dailyAverage = days.length ? Math.round(rangeSeconds / days.length) : 0
  const selected = selectedDay ? days.find(d => d.day === selectedDay) ?? null : null
  const todayKey = stats?.last30.at(-1)?.day

  const chooseRange = (next: Range) => {
    setRange(next)
    setSelectedDay(null)
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog stats-dialog" role="dialog" aria-modal="true" aria-label="Reading stats" onMouseDown={e => e.stopPropagation()}>
        <header className="dialog-header">
          <h2>Reading stats</h2>
          <button className="modal-close" onClick={onClose} title="Close" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="dialog-body stats-body">
          {!stats && !error && <p className="aids-empty">Loading…</p>}
          {error && <p className="error-text">{error}</p>}
          {stats && (
            <>
              <div className="stats-cards">
                <div className="stats-card">
                  <span className="stats-card-ico"><Clock size={15} /></span>
                  <span className="stats-card-val">{fmt(stats.totalSeconds)}</span>
                  <span className="stats-card-lbl">total read</span>
                  <span className="stats-card-sub">{stats.activeDays} active {stats.activeDays === 1 ? 'day' : 'days'}</span>
                </div>
                <div className="stats-card">
                  <span className="stats-card-ico"><BookOpen size={15} /></span>
                  <span className="stats-card-val">{fmt(stats.todaySeconds)}</span>
                  <span className="stats-card-lbl">today</span>
                  <span className="stats-card-sub">{todayKey ? fmtWeekday(todayKey) : ''}</span>
                </div>
                <div className="stats-card">
                  <span className="stats-card-ico"><Flame size={15} /></span>
                  <span className="stats-card-val">{stats.streakDays}</span>
                  <span className="stats-card-lbl">day streak</span>
                  <span className="stats-card-sub">best {stats.bestStreak}</span>
                </div>
              </div>

              <div className="stats-section-row">
                <h4 className="stats-section">Reading days</h4>
                <div className="stats-range" role="group" aria-label="Chart range">
                  <button className={range === 7 ? 'active' : ''} onClick={() => chooseRange(7)}>7 days</button>
                  <button className={range === 30 ? 'active' : ''} onClick={() => chooseRange(30)}>30 days</button>
                </div>
              </div>
              <div className={`stats-chart${range === 30 ? ' stats-chart-30' : ''}`}>
                {days.map((d, i) => {
                  const frac = d.seconds > 0 ? Math.max(0.04, d.seconds / maxDay) : 0
                  const isSelected = d.day === selectedDay
                  // 30-day labels sit every 7th bar counting BACK from today
                  // (≈5 labels, evenly spaced): anchoring from the start plus
                  // the last bar collides "Oct 27" with "Oct 29"
                  const showLabel = range === 7 || (days.length - 1 - i) % 7 === 0
                  return (
                    <button
                      key={d.day}
                      type="button"
                      className={`stats-bar-col${isSelected ? ' selected' : ''}`}
                      onClick={() => setSelectedDay(isSelected ? null : d.day)}
                      aria-pressed={isSelected}
                      aria-label={`${fmtWeekday(d.day)}: ${fmt(d.seconds)}`}
                      title={`${fmtWeekday(d.day)} · ${fmt(d.seconds)}`}
                    >
                      <div className="stats-bar-wrap">
                        {/* composited grow: full-height bar scaled from the
                            bottom instead of animating layout height */}
                        <div className="stats-bar" style={{ transform: `scaleY(${frac})`, opacity: frac > 0 ? .85 : 0 }} />
                      </div>
                      <span className="stats-bar-label">
                        {showLabel
                          ? (range === 7 ? DAY_LABEL[localDay(d.day).getDay()] : fmtDay(d.day))
                          : ''}
                      </span>
                    </button>
                  )
                })}
              </div>
              <p className="stats-chart-note">
                <TrendingUp size={12} />
                <span>
                  {range}-day average <b>{fmt(dailyAverage)}</b>
                  {stats.bestDay && <> · best day <b>{fmt(stats.bestDay.seconds)}</b> ({fmtDay(stats.bestDay.day)})</>}
                </span>
              </p>

              {selected && (
                <div className="stats-day-detail">
                  <div className="stats-day-head">
                    <strong>{fmtWeekday(selected.day)}</strong>
                    <span>{fmt(selected.seconds)}</span>
                  </div>
                  {selected.books.length ? (
                    <ul className="stats-day-books">
                      {selected.books.slice(0, 6).map(b => (
                        <li key={b.bookId}>
                          <span title={titleOf(b.bookId)}>{titleOf(b.bookId)}</span>
                          <b>{fmt(b.seconds)}</b>
                        </li>
                      ))}
                      {selected.books.length > 6 && (
                        <li className="stats-day-more">+{selected.books.length - 6} more</li>
                      )}
                    </ul>
                  ) : (
                    <p className="stats-day-empty">No reading logged on this day.</p>
                  )}
                </div>
              )}

              {stats.perBook.length > 0 && (
                <>
                  <h4 className="stats-section">By book</h4>
                  <ul className="stats-book-list">
                    {stats.perBook.map(b => {
                      const book = booksById.get(b.bookId)
                      const progress = typeof book?.progress_fraction === 'number'
                        ? Math.max(0, Math.min(1, book.progress_fraction))
                        : null
                      return (
                        <li key={b.bookId} className="stats-book-row">
                          <div className="stats-book-main">
                            <span className="stats-book-title" title={titleOf(b.bookId)}>{titleOf(b.bookId)}</span>
                            <span className="stats-book-meta">
                              {progress != null && <span className="stats-book-pct">{Math.round(progress * 100)}%</span>}
                              <span className="stats-book-time">{fmt(b.seconds)}</span>
                            </span>
                          </div>
                          {progress != null && (
                            <div className="stats-book-bar" aria-hidden="true">
                              <i style={{ width: `${progress * 100}%` }} />
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
              <p className="theme-note">
                Time is tracked automatically while you read — the clock runs
                only while the reader is open, visible and in active use
                (narration counts too; 3+ idle minutes pause it).
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
