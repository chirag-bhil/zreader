import { Bookmark, Search, Settings as Gear, Headphones, Zap, AlignLeft, ArrowDownToLine, ChevronLeft, ChevronRight } from 'lucide-react'
import { BottomSheet } from '../BottomSheet'
import { Slider, Stepper } from '../SettingsDrawer'
import { PageJumpInput } from './PageJumpInput'
import type { ReaderPanelId } from './MobileReaderBar'
import type { ReaderSettings, ThemeMode } from '../../types'
import { themes } from '../../settings'
import type { TTSController } from '../../hooks/useTTS'
import { formatReadingTime, type ReadingProgress, type ReadingTimeEstimate } from '../../lib/readingProgress'

interface Props {
  panel: ReaderPanelId | null
  onClose: () => void
  settings: ReaderSettings
  onChange: (partial: Partial<ReaderSettings>) => void
  isDark: boolean
  percent: number
  scrub: number | null
  setScrub: (v: number | null) => void
  chapterLabel: string
  pageTotal: number
  progressInfo: ReadingProgress
  timeEstimate: ReadingTimeEstimate | null
  /** explains where the time-left figures come from (personal pace vs default) */
  timeHint?: string
  onGoToFraction: (v: number) => void
  onPrev: () => void
  onNext: () => void
  bookmarked: boolean
  onToggleBookmark: () => void
  onSearch: () => void
  onOpenSettings: () => void
  tts: TTSController
  rsvpActive: boolean
  onRsvp: () => void
  paraActive: boolean
  onPara: () => void
  autoOn: boolean
  onAuto: () => void
}

/** slide-up panels behind the mobile reader tab bar (Readest port) */
export function ReaderPanels({
  panel, onClose, settings, onChange, isDark,
  percent, scrub, setScrub, chapterLabel, pageTotal, progressInfo, timeEstimate, timeHint, onGoToFraction, onPrev, onNext,
  bookmarked, onToggleBookmark, onSearch, onOpenSettings,
  tts, rsvpActive, onRsvp, paraActive, onPara, autoOn, onAuto,
}: Props) {
  const row = (label: string, icon: React.ReactNode, onClick: () => void, active = false) => (
    <button className={`sheet-row${active ? ' checked' : ''}`} onClick={() => { onClose(); onClick() }}>
      <span className="sheet-row-label">{label}</span>
      <span className="sheet-row-check">{icon}</span>
    </button>
  )

  return (
    <>
      <BottomSheet open={panel === 'appearance'} onClose={onClose} snapHeight={0.6} title="Appearance">
        <div className="reader-panel-body">
          <div className="settings-group">
            <h4>Mode</h4>
            <div className="segmented">
              {(['light', 'dark', 'auto'] as ThemeMode[]).map(mode => (
                <button key={mode}
                  className={settings.themeMode === mode ? 'active' : ''}
                  onClick={() => onChange({ themeMode: mode })}
                >
                  {mode === 'auto' ? 'Auto' : mode[0].toUpperCase() + mode.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="settings-group">
            <h4>Theme</h4>
            <div className="theme-grid reader-panel-themes">
              {themes.map(t => {
                const base = isDark ? t.dark : t.light
                return (
                  <button key={t.name}
                    className={`theme-swatch${settings.theme === t.name ? ' active' : ''}`}
                    onClick={() => onChange({ theme: t.name })}
                    title={t.label}
                  >
                    <span className="theme-aa" style={{ background: base.bg, color: base.fg }}>Aa</span>
                    <span className="theme-name">{t.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
          <div className="settings-group">
            <Stepper label="Font size (px)" value={settings.fontSize} min={4} max={200} step={1}
              onChange={v => onChange({ fontSize: v })} />
            <Slider label="Line height" value={settings.lineHeight} min={1} max={2.2} step={0.05}
              format={v => v.toFixed(2)}
              onChange={v => onChange({ lineHeight: v })} />
            <label className="slider">
              Page gap
              <select value={settings.gap} onChange={e => onChange({ gap: Number(e.target.value) })}>
                {[0, 5, 10, 15, 20, 30, 40].map(g => <option key={g} value={g}>{g}%</option>)}
              </select>
            </label>
            <div className="segmented" style={{ marginTop: 8 }}>
              {(['paginated', 'scrolled'] as const).map(flow => (
                <button key={flow}
                  className={settings.flow === flow ? 'active' : ''}
                  onClick={() => onChange({ flow })}
                >
                  {flow === 'paginated' ? 'Pages' : 'Scroll'}
                </button>
              ))}
            </div>
            <div className="segmented" style={{ marginTop: 8 }}>
              {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                <button key={String(value)}
                  className={settings.showStickyProgressBar === value ? 'active' : ''}
                  onClick={() => onChange({ showStickyProgressBar: value })}
                >
                  {`Progress bar: ${label}`}
                </button>
              ))}
            </div>
            <div className="segmented" style={{ marginTop: 8 }}>
              {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                <button key={String(value)}
                  className={settings.showRemainingTime === value ? 'active' : ''}
                  onClick={() => onChange({ showRemainingTime: value })}
                >
                  {`Time estimates: ${label}`}
                </button>
              ))}
            </div>
          </div>
        </div>
      </BottomSheet>

      <BottomSheet open={panel === 'progress'} onClose={onClose} snapHeight={0.62} title="Progress">
        <div className="reader-panel-body">
          <div className="progress-overview-head">
            <div>
              <span className="progress-overview-kicker">Reading progress</span>
              <strong>{Math.round(Math.max(0, Math.min(1, percent)) * 100)}%</strong>
            </div>
            <span className="progress-chapter" title={chapterLabel}>{chapterLabel || 'Current chapter'}</span>
          </div>
          {settings.showRemainingTime && (
            <div className="progress-time-grid" aria-label="Estimated reading time remaining">
              <div className="progress-time-card" title={timeHint}>
                <span>Chapter left</span>
                <strong>{formatReadingTime(timeEstimate?.chapterMinutes ?? null)}</strong>
                <small>{timeEstimate?.chapterPagesLeft != null ? `${timeEstimate.chapterPagesLeft} pages` : 'Chapter boundary unavailable'}</small>
              </div>
              <div className="progress-time-card book-time" title={timeHint}>
                <span>Book left</span>
                <strong>{formatReadingTime(timeEstimate?.bookMinutes ?? null)}</strong>
                <small>{timeEstimate?.bookPagesLeft != null ? `${timeEstimate.bookPagesLeft} pages` : 'Page count unavailable'}</small>
              </div>
            </div>
          )}
          <div className="progress-summary" aria-label="Reading progress details">
            <div className="progress-stat">
              <span>Book page</span>
              <strong>{progressInfo.bookPage != null ? `${progressInfo.bookPage} / ${progressInfo.bookPages}` : `${Math.round((scrub ?? percent) * 100)}%`}</strong>
            </div>
            <div className="progress-stat">
              <span>Chapter page</span>
              <strong>{progressInfo.chapterPage != null ? `${progressInfo.chapterPage} / ${progressInfo.chapterPages}` : `${Math.round((scrub ?? percent) * 100)}%`}</strong>
            </div>
            <div className="progress-stat">
              <span>Pages left</span>
              <strong>{progressInfo.chapterPagesLeft != null ? `${progressInfo.chapterPagesLeft} pages` : (timeEstimate?.chapterPagesLeft != null ? `${timeEstimate.chapterPagesLeft} pages` : '—')}</strong>
            </div>
          </div>
          <input
            className="progress-slider reader-panel-slider"
            type="range" min={0} max={100} step={0.1}
            value={Math.round((scrub ?? percent) * 1000) / 10}
            onChange={e => setScrub(Number(e.target.value) / 100)}
            onPointerUp={() => {
              if (scrub != null) onGoToFraction(scrub)
              setScrub(null)
            }}
            // a touch drag released off-element, a pointercancel (gesture
            // steal, alert, system shade) or an unmounted panel left `scrub`
            // set forever — the slider froze at the scrub value. Any of these
            // endings commits-or-clears it.
            onPointerCancel={() => setScrub(null)}
            onLostPointerCapture={() => setScrub(null)}
            onKeyUp={e => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                if (scrub != null) onGoToFraction(scrub)
                setScrub(null)
              }
            }}
            aria-label="Jump to location"
          />
          <div className="progress-row">
            <button className="pill-btn" onClick={onPrev} aria-label="Previous page"><ChevronLeft size={18} /></button>
            {(() => {
              const total = pageTotal > 0 ? pageTotal : 0
              const cur = total > 0
                ? Math.max(1, Math.min(total, Math.floor((scrub ?? percent) * total) + 1))
                : Math.max(1, Math.floor((scrub ?? percent) * 100) + 1)
              const dispTotal = total > 0 ? total : '—'
              return total > 0 ? (
                <PageJumpInput
                  page={cur}
                  total={total}
                  onJump={n => onGoToFraction((n - 0.5) / total)}
                />
              ) : (
                <span className="theme-note" title="Page count not yet available — using percent">
                  Page {cur} / {dispTotal} · {Math.round((scrub ?? percent) * 100)}%
                </span>
              )
            })()}
            <button className="pill-btn" onClick={onNext} aria-label="Next page"><ChevronRight size={18} /></button>
          </div>
        </div>
      </BottomSheet>

      <BottomSheet open={panel === 'more'} onClose={onClose} snapHeight={0.6} title="More">
        <div className="reader-panel-body reader-panel-more">
          {row(bookmarked ? 'Remove bookmark' : 'Bookmark page',
            <Bookmark size={15} fill={bookmarked ? 'currentColor' : 'none'} />, onToggleBookmark, bookmarked)}
          {row('Search in book', <Search size={15} />, onSearch)}
          {row('Settings', <Gear size={15} />, onOpenSettings)}
          <div className="sheet-sep" />
          {row('Read aloud (TTS)', <Headphones size={15} />, () => { if (tts.active) tts.stop(); else tts.start() }, tts.active)}          {row('Speed reading (RSVP)', <Zap size={15} />, onRsvp, rsvpActive)}
          {row('Paragraph mode', <AlignLeft size={15} />, onPara, paraActive)}
          {row('Auto-scroll', <ArrowDownToLine size={15} />, onAuto, autoOn)}
        </div>
      </BottomSheet>
    </>
  )
}
