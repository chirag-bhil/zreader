import { useState } from 'react'
import { Minus, Plus, Languages, X, BookText } from 'lucide-react'
import type { AiLookupResult, DictEntry } from '../../api'
import type { AiErrorInfo } from '../../lib/aiErrors'
import { usePopupPosition } from '../../lib/popupPosition'
import { useRetryCountdown } from '../../hooks/useRetryCountdown'

interface Props {
  x: number
  y: number
  word: string
  lang: string
  mode: 'dictionary' | 'ai'
  entries: DictEntry[]
  aiResult: AiLookupResult | null
  aiError: string | null
  /** the structured failure — kind, retryability, the provider's own words */
  aiErrorInfo?: AiErrorInfo | null
  loading: boolean
  error: string | null
  needsConfig: boolean
  fontSize: number
  onFontSizeChange: (size: number) => void
  /** replay the exact same lookup — offered when the failure is retryable */
  onRetry?: () => void
  onTranslate: () => void
  onClose: () => void
}

export function LookupPopup({
  x, y, word, mode, entries, aiResult, aiError, aiErrorInfo, loading, error, needsConfig,
  fontSize, onFontSizeChange, onRetry, onTranslate, onClose,
}: Props) {
  const [attempt, setAttempt] = useState(0)
  const retryInSeconds = useRetryCountdown(aiErrorInfo?.retryAfterSeconds ?? null)
  const { ref, style } = usePopupPosition(x, y, `${loading}-${attempt}`)
  return (
    <>
      <div className="aids-backdrop" onPointerDown={onClose} onMouseDown={onClose} />
      <div
        ref={ref}
        className="aids-popup"
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        style={{ ...style, fontSize }}
      >
        <header className="aids-header">
          <span className="aids-title">
            {word}
            {mode === 'ai'
              ? <span className="aids-lang">AI</span>
              : <span className="aids-lang">Dictionary</span>}
          </span>
          <div className="aids-actions">
            <button className="pill-btn aids-font" onClick={() => onFontSizeChange(Math.max(11, fontSize - 1))}
              disabled={fontSize <= 11} title="Smaller text" aria-label="Smaller text"><Minus size={13} /></button>
            <button className="pill-btn aids-font" onClick={() => onFontSizeChange(Math.min(20, fontSize + 1))}
              disabled={fontSize >= 20} title="Larger text" aria-label="Larger text"><Plus size={13} /></button>
            <button className="btn ghost small" onClick={onTranslate} title="Translate" aria-label="Translate"><Languages size={14} /></button>
            <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
          </div>
        </header>
        <div className="aids-body">
          {loading && <p className="aids-empty">Looking up…</p>}
          {!loading && error && <p className="aids-empty">{error}</p>}
          {!loading && !error && aiError && (
            <div className="aids-error">
              <p className="aids-empty">{aiError}</p>
              {aiErrorInfo?.detail && aiErrorInfo.detail !== aiErrorInfo.message && (
                <p className="aids-error-detail">{aiErrorInfo.detail}</p>
              )}
              {retryInSeconds > 0
                ? <button className="chip" disabled>Retry in {retryInSeconds}s</button>
                : onRetry && aiErrorInfo?.retryable
                  ? <button className="chip" onClick={() => { setAttempt(n => n + 1); onRetry() }}>Retry</button>
                  : null}
            </div>
          )}
          {!loading && needsConfig && (
            <p className="aids-empty">
              No AI provider configured. Open Settings → AI &amp; Lookup to add your API
              key, or switch the lookup engine back to Dictionary.
            </p>
          )}
          {!loading && mode === 'ai' && aiResult && (
            <div className="ai-lookup">
              {aiResult.notice && <p className="aids-empty ai-lookup-notice">{aiResult.notice}</p>}
              {aiResult.meaning && <p className="ai-meaning">{aiResult.meaning}</p>}
              {aiResult.citation && (
                <p className="ai-lookup-citation">
                  <BookText size={12} /> Also in this book: {aiResult.citation.chapter}
                  {aiResult.passageCount && aiResult.passageCount > 1
                    ? ` (and ${aiResult.passageCount - 1} more place${aiResult.passageCount - 1 === 1 ? '' : 's'})`
                    : ''}
                </p>
              )}
              {aiResult.part_of_speech && <div className="dict-pos">{aiResult.part_of_speech}</div>}
              {aiResult.context_explanation && (
                <p className="ai-context"><strong>In this context:</strong> {aiResult.context_explanation}</p>
              )}
              {aiResult.other_meanings && aiResult.other_meanings.length > 0 && (
                <div className="ai-section">
                  <div className="ai-section-title">Other meanings</div>
                  <ul className="ai-list">
                    {aiResult.other_meanings.map((m, i) => <li key={i}>{m}</li>)}
                  </ul>
                </div>
              )}
              {aiResult.synonyms && aiResult.synonyms.length > 0 && (
                <div className="ai-section">
                  <div className="ai-section-title">Synonyms</div>
                  <span className="ai-synonyms">{aiResult.synonyms.join(' · ')}</span>
                </div>
              )}
              {aiResult.example && (
                <div className="ai-section">
                  <div className="ai-section-title">Example</div>
                  <p className="ai-example">{aiResult.example}</p>
                </div>
              )}
            </div>
          )}
          {!loading && !aiError && mode === 'dictionary' && entries.length === 0 && (
            <p className="aids-empty">No definitions found for “{word}”.</p>
          )}
          {!loading && mode === 'dictionary' && entries.map((e, i) => (
            <div key={i} className="dict-entry">
              {e.pos && <div className="dict-pos">{e.pos}</div>}
              <ul className="dict-defs">
                {e.definitions.map((d, j) => (
                  <li key={j} className="dict-def">
                    <span>{d.text}</span>
                    {d.example && <span className="dict-example">{d.example}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
