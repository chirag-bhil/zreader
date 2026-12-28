import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { usePopupPosition } from '../../lib/popupPosition'

interface Props {
  x: number
  y: number
  initialPattern: string
  saving: boolean
  onSave: (input: {
    pattern: string
    replacement: string
    caseSensitive: boolean
    wholeWord: boolean
    isRegex: boolean
    scope: 'book' | 'all'
  }) => void
  onManage: () => void
  onClose: () => void
}

// Create a proofread rule from the current selection (Readest ProofreadPopup
// port): the selected text pre-fills the pattern; the replacement + matching
// options define a find-and-replace rule applied to the book text.
export function ProofreadPopup({
  x, y, initialPattern, saving,
  onSave, onManage, onClose,
}: Props) {
  const [pattern, setPattern] = useState(initialPattern)
  const [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(true)
  const [wholeWord, setWholeWord] = useState(true)
  const [isRegex, setIsRegex] = useState(false)
  const [scope, setScope] = useState<'book' | 'all'>('book')
  const [error, setError] = useState<string | null>(null)
  const { ref, style } = usePopupPosition(x, y, `${saving}-${pattern.length}`)

  useEffect(() => {
    if (!isRegex) return
    try {
      new RegExp(pattern)
      setError(null)
    } catch {
      setError('Invalid regular expression')
    }
  }, [pattern, isRegex])

  const save = () => {
    const p = pattern.trim()
    if (!p) {
      setError('Pattern is required')
      return
    }
    if (isRegex) {
      try {
        new RegExp(p)
      } catch {
        setError('Invalid regular expression')
        return
      }
    }
    setError(null)
    onSave({ pattern: p, replacement, caseSensitive, wholeWord, isRegex, scope })
  }

  const toggle = (label: string, value: boolean, onChange: (v: boolean) => void) => (
    <button
      className={`proof-toggle${value ? ' active' : ''}`}
      onClick={() => onChange(!value)}
      role="switch"
      aria-checked={value}
    >{label}</button>
  )

  return (
    <>
      <div className="aids-backdrop" onMouseDown={onClose} />
      <div ref={ref} className="aids-popup proof-popup" style={style}>
        <header className="aids-header">
          <span className="aids-title">Fix with a rule</span>
          <div className="aids-actions">
            <button className="btn ghost small" onClick={onManage} title="Manage rules">Rules</button>
            <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
          </div>
        </header>
        <div className="aids-body proof-body">
          <label className="proof-label">Find</label>
          <input
            className="proof-input"
            value={pattern}
            onChange={e => setPattern(e.target.value)}
            placeholder="Text or pattern to find…"
            autoFocus
            onKeyDown={e => {
              e.stopPropagation()
              if (e.key === 'Enter') save()
              else if (e.key === 'Escape') onClose()
            }}
          />
          <label className="proof-label">Replace with</label>
          <input
            className="proof-input"
            value={replacement}
            onChange={e => setReplacement(e.target.value)}
            placeholder="Replacement text (empty deletes)"
            onKeyDown={e => {
              e.stopPropagation()
              if (e.key === 'Enter') save()
              else if (e.key === 'Escape') onClose()
            }}
          />
          <div className="proof-options">
            {toggle('Match case', caseSensitive, setCaseSensitive)}
            {toggle('Whole word', wholeWord, setWholeWord)}
            {toggle('Regex', isRegex, setIsRegex)}
          </div>
          <div className="proof-options proof-scope">
            <span className="proof-scope-label">Applies to</span>
            <div className="segmented proof-seg">
              <button className={scope === 'book' ? 'active' : ''} onClick={() => setScope('book')}>
                This book
              </button>
              <button className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}>
                Every book
              </button>
            </div>
          </div>
          {error && <p className="proof-error">{error}</p>}
          <div className="proof-actions">
            <button className="btn ghost small" onClick={onClose}>Cancel</button>
            <button className="btn primary small" onClick={save} disabled={saving}>
              {saving ? 'Saving…' : 'Save rule'}
            </button>
          </div>
          <p className="theme-note">
            The rule is applied instantly to every page of the book
            {scope === 'all' ? ' and all other books' : ''}. Whole-word and case
            options are honored for punctuation and CJK text too.
          </p>
        </div>
      </div>
    </>
  )
}
