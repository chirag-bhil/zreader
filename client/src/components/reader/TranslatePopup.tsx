import { useEffect, useState } from 'react'
import { Minus, Plus, X } from 'lucide-react'
import { aiTranslate, translateText } from '../../api'
import { parseAiError, type AiErrorInfo } from '../../lib/aiErrors'
import { usePopupPosition } from '../../lib/popupPosition'
import { useRetryCountdown } from '../../hooks/useRetryCountdown'

export const LANG_OPTIONS: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'es', label: 'Español' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'it', label: 'Italiano' },
  { code: 'pt', label: 'Português' },
  { code: 'ru', label: 'Русский' },
  { code: 'ar', label: 'العربية' },
  { code: 'zh', label: '中文' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'bn', label: 'বাংলা' },
  { code: 'pa', label: 'ਪੰਜਾਬੀ' },
  { code: 'ta', label: 'தமிழ்' },
  { code: 'te', label: 'తెలుగు' },
  { code: 'gu', label: 'ગુજરાતી' },
  { code: 'mr', label: 'मराठी' },
]

interface Props {
  x: number
  y: number
  text: string
  from: string
  /** the book the selection came from — the server caches the AI answer on it */
  bookId?: string
  target: string
  engine: 'free' | 'ai'
  fontSize: number
  onEngineChange: (engine: 'free' | 'ai') => void
  onTargetChange: (lang: string) => void
  onFontSizeChange: (size: number) => void
  onClose: () => void
}

export function TranslatePopup({
  x, y, text, from, bookId, target, engine, fontSize,
  onEngineChange, onTargetChange, onFontSizeChange, onClose,
}: Props) {
  const [result, setResult] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [errorInfo, setErrorInfo] = useState<AiErrorInfo | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retryInSeconds = useRetryCountdown(errorInfo?.retryAfterSeconds ?? null)
  const { ref, style } = usePopupPosition(x, y, `${engine}-${loading}-${attempt}`)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErrorInfo(null)
    setResult(null)
    setNotice(null)
    const run = engine === 'ai'
      ? aiTranslate(text, from, target, bookId)
      : translateText(text, from, target)
    run.then(res => {
      if (!cancelled) {
        setResult(res.translated)
        setNotice('notice' in res && typeof res.notice === 'string' ? res.notice : null)
        setLoading(false)
      }
    }).catch(err => {
      if (!cancelled) {
        // the server explains quota / key / rate-limit failures far better than
        // a generic line, and it knows whether a retry is worth offering
        const fallback = engine === 'ai'
          ? 'AI translation failed — check your AI settings, or switch to Free translation.'
          : 'Translation failed — check your connection.'
        const info = parseAiError(err, fallback)
        setErrorInfo(engine === 'ai' && info.kind === 'config'
          ? { ...info, message: 'No AI provider configured — open Settings → AI & Lookup, or use Free translation.' }
          : info)
        setLoading(false)
      }
    })
    return () => { cancelled = true }
  }, [text, from, target, engine, attempt, bookId])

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
          <span className="aids-title">Translate</span>
          <div className="aids-actions">
            <div className="segmented aids-segmented">
              <button
                className={engine === 'free' ? 'active' : ''}
                onClick={() => onEngineChange('free')}
                title="Free translation (MyMemory)"
              >Free</button>
              <button
                className={engine === 'ai' ? 'active' : ''}
                onClick={() => onEngineChange('ai')}
                title="AI translation (your provider)"
              >AI</button>
            </div>
            <select
              className="aids-lang-select"
              value={target}
              onChange={e => onTargetChange(e.target.value)}
              title="Target language"
            >
              {LANG_OPTIONS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
            <button className="pill-btn aids-font" onClick={() => onFontSizeChange(Math.max(11, fontSize - 1))}
              disabled={fontSize <= 11} title="Smaller text" aria-label="Smaller text"><Minus size={13} /></button>
            <button className="pill-btn aids-font" onClick={() => onFontSizeChange(Math.min(20, fontSize + 1))}
              disabled={fontSize >= 20} title="Larger text" aria-label="Larger text"><Plus size={13} /></button>
            <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
          </div>
        </header>
        <div className="aids-body">
          <p className="trans-source">{text}</p>
          <div className="trans-result">
            {loading && <p className="aids-empty">{engine === 'ai' ? 'AI is translating…' : 'Translating…'}</p>}
            {!loading && errorInfo && (
              <div className="aids-error">
                <p className="aids-empty">{errorInfo.message}</p>
                {errorInfo.detail && errorInfo.detail !== errorInfo.message && (
                  <p className="aids-error-detail">{errorInfo.detail}</p>
                )}
                {retryInSeconds > 0
                  ? <button className="chip" disabled>Retry in {retryInSeconds}s</button>
                  : errorInfo.retryable
                    ? <button className="chip" onClick={() => setAttempt(n => n + 1)}>Retry</button>
                    : null}
              </div>
            )}
            {!loading && result && <p>{result}</p>}
            {!loading && result && notice && <p className="ai-notice trans-notice">{notice}</p>}
          </div>
        </div>
      </div>
    </>
  )
}
