import { useState } from 'react'
import { X, Trash2, ArrowRight, Plus } from 'lucide-react'
import type { ProofreadRule } from '../../types'

interface Props {
  rules: ProofreadRule[]
  onAdd: (input: {
    pattern: string
    replacement: string
    caseSensitive: boolean
    wholeWord: boolean
    isRegex: boolean
    scope: 'book' | 'all'
  }) => void
  onToggle: (id: string, enabled: boolean) => void
  onRemove: (id: string) => void
  onClose: () => void
}

// proofread rules manager (Readest ProofreadRules dialog port): list, toggle,
// delete, and hand-create find-and-replace rules
export function ProofreadRulesPanel({ rules, onAdd, onToggle, onRemove, onClose }: Props) {
  const [adding, setAdding] = useState(false)
  const [pattern, setPattern] = useState('')
  const [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(true)
  const [wholeWord, setWholeWord] = useState(true)
  const [isRegex, setIsRegex] = useState(false)
  const [scope, setScope] = useState<'book' | 'all'>('book')
  const [error, setError] = useState<string | null>(null)

  const save = () => {
    const p = pattern.trim()
    if (!p) return
    if (isRegex) {
      try {
        new RegExp(p)
      } catch {
        setError('Invalid regular expression')
        return
      }
    }
    onAdd({ pattern: p, replacement, caseSensitive, wholeWord, isRegex, scope })
    setPattern('')
    setReplacement('')
    setAdding(false)
    setError(null)
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="proof-modal" role="dialog" aria-modal="true" aria-label="Proofread rules" onMouseDown={e => e.stopPropagation()}>
        <header className="aids-header">
          <span className="aids-title">Proofread rules</span>
          <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
        </header>
        <div className="proof-modal-body">
          {rules.length === 0 && !adding && (
            <p className="sidebar-empty">
              No rules yet. Select text in the book and pick “Fix”, or create a
              rule below — e.g. replace “teh” with “the” everywhere.
            </p>
          )}
          <ul className="proof-rule-list">
            {rules.map(r => (
              <li key={r.id} className={`proof-rule-item${r.enabled ? '' : ' disabled'}`}>
                <button
                  className={`proof-rule-toggle${r.enabled ? ' active' : ''}`}
                  onClick={() => onToggle(r.id, !r.enabled)}
                  role="switch"
                  aria-checked={r.enabled}
                  title={r.enabled ? 'Rule active — click to pause' : 'Paused — click to activate'}
                />
                <div className="proof-rule-main">
                  <span className="proof-rule-pattern">
                    {r.pattern} <ArrowRight size={11} className="proof-rule-arrow" /> {r.replacement || '␣'}
                  </span>
                  <span className="proof-rule-meta">
                    {r.book_id ? 'This book' : 'Every book'}
                    {r.is_regex ? ' · regex' : ''}
                    {!r.case_sensitive ? ' · ignore case' : ''}
                    {!r.whole_word ? ' · anywhere' : ''}
                  </span>
                </div>
                <button className="annotation-delete" title="Delete rule" aria-label="Delete rule" onClick={() => onRemove(r.id)}><Trash2 size={13} /></button>
              </li>
            ))}
          </ul>

          {adding ? (
            <div className="proof-add">
              <input
                className="proof-input"
                value={pattern}
                onChange={e => setPattern(e.target.value)}
                placeholder="Find…"
                autoFocus
                onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') save() }}
              />
              <input
                className="proof-input"
                value={replacement}
                onChange={e => setReplacement(e.target.value)}
                placeholder="Replace with…"
                onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') save() }}
              />
              <div className="proof-options">
                <button className={`proof-toggle${caseSensitive ? ' active' : ''}`} onClick={() => setCaseSensitive(v => !v)}>Match case</button>
                <button className={`proof-toggle${wholeWord ? ' active' : ''}`} onClick={() => setWholeWord(v => !v)}>Whole word</button>
                <button className={`proof-toggle${isRegex ? ' active' : ''}`} onClick={() => setIsRegex(v => !v)}>Regex</button>
              </div>
              <div className="proof-options proof-scope">
                <span className="proof-scope-label">Applies to</span>
                <div className="segmented proof-seg">
                  <button className={scope === 'book' ? 'active' : ''} onClick={() => setScope('book')}>This book</button>
                  <button className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}>Every book</button>
                </div>
              </div>
              {error && <p className="proof-error">{error}</p>}
              <div className="proof-actions">
                <button className="btn ghost small" onClick={() => { setAdding(false); setError(null) }}>Cancel</button>
                <button className="btn primary small" onClick={save}>Add rule</button>
              </div>
            </div>
          ) : (
            <button className="btn ghost small proof-add-btn" onClick={() => setAdding(true)}><Plus size={13} /> Add rule</button>
          )}
        </div>
      </div>
    </div>
  )
}
