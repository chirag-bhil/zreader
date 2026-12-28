import { useEffect, useRef, useState } from 'react'
import { Underline, NotebookPen, Copy, Quote, BookOpen, Languages, Sparkles, Wrench, Play, Waves, Trash2, StickyNote, Check, LibraryBig, X } from 'lucide-react'
import { getHighlightColorList, highlightColorHex, type CustomHighlightColor, type HighlightColor } from '../../lib/annotations'
import { usePopupPosition } from '../../lib/popupPosition'
import type { Annotation } from '../../types'
import { useIsMobile } from '../../hooks/useIsMobile'

interface Props {
  x: number
  y: number
  customs?: CustomHighlightColor[]
  /** tool ids to show, in order (settings.annotationTools) */
  tools: string[]
  onHighlight: (color: HighlightColor | string) => void
  onUnderline: () => void
  onSquiggly: () => void
  onNote: () => void
  onCopy: () => void
  onQuote: () => void
  onTTS: () => void
  onLookup: () => void
  onTranslate: () => void
  onAskAI: () => void
  onFix: () => void
  onClose?: () => void
  annotation?: Annotation
  onAnnotationPatch?: (patch: Partial<Annotation>) => void
  onAnnotationDelete?: () => void
  onAnnotationClose?: () => void
  annotationStartEditing?: boolean
  /** anchor for the "above" placement — the highlight's top edge */
  aboveY?: number
}

export function SelectionToolbar({
  x, y, customs, tools, onHighlight, onUnderline, onSquiggly, onNote, onCopy, onQuote,
  onTTS, onLookup, onTranslate, onAskAI, onFix, onClose, annotation, onAnnotationPatch,
  onAnnotationDelete, onAnnotationClose, annotationStartEditing, aboveY,
}: Props) {
  const colors = getHighlightColorList(customs ?? [])
  const isMobile = useIsMobile()
  const show = (id: string) => tools.includes(id)
  const [editingNote, setEditingNote] = useState(annotationStartEditing ?? false)
  const [noteDraft, setNoteDraft] = useState(annotation?.note ?? '')
  // delete is two-tap: the first tap asks, the second confirms — a stray tap
  // on the trash icon must not destroy the annotation (and its note) outright
  const [confirmDelete, setConfirmDelete] = useState(false)
  const deleteResetTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (deleteResetTimer.current) window.clearTimeout(deleteResetTimer.current)
  }, [])
  // same-mount annotation swaps (annotation id key covers most, but the
  // patch path mutates notePop in place) — keep the draft in sync
  const annotationId = annotation?.id
  useEffect(() => {
    setEditingNote(annotationStartEditing ?? false)
    setNoteDraft(annotation?.note ?? '')
    setConfirmDelete(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotationId])
  const { ref, style } = usePopupPosition(
    x,
    y,
    `${tools.join(',')}-${annotation?.id ?? 'selection'}-${editingNote}`,
    // the annotation editor must never cover the highlight it edits: drop it
    // below, and only flip above (anchored to the highlight's TOP) when the
    // bottom of the screen leaves no room
    annotation && aboveY != null ? { prefer: 'below', aboveY } : undefined,
  )
  const annotationStyle = annotation?.style === 'squiggly'
    ? 'squiggly'
    : annotation?.kind === 'underline' ? 'underline' : 'highlight'
  const currentHex = highlightColorHex(annotation?.color ?? 'yellow')
  const patch = (value: Partial<Annotation>) => onAnnotationPatch?.(value)
  const saveNote = () => {
    patch({ note: noteDraft.trim() ? noteDraft.trim() : null })
    setEditingNote(false)
  }
  return (
    <div
      ref={ref}
      className={`markup-toolbar${annotation ? ' annotation-mode' : ''}${isMobile ? ' markup-toolbar-mobile' : ''}`}
      role="toolbar"
      aria-label={annotation ? 'Edit annotation' : 'Selection actions'}
      style={{
        left: style.left,
        top: style.top,
        transform: style.transform,
        visibility: style.visibility,
      }}
    >
      {annotation && (
        <div className="markup-annotation-edit" role="group" aria-label="Edit annotation"
          style={{ '--annotation-color': currentHex } as React.CSSProperties}>
          <div className="markup-annotation-styles" role="group" aria-label="Annotation style">
            {(['highlight', 'underline', 'squiggly'] as const).map(s => (
              <button
                key={s}
                className={`annotation-style-btn${annotationStyle === s ? ' active' : ''}`}
                title={s === 'squiggly' ? 'Squiggly underline' : s}
                aria-label={s === 'squiggly' ? 'Squiggly underline' : s}
                aria-pressed={annotationStyle === s}
                onClick={() => patch(s === 'highlight'
                  ? { kind: 'highlight', style: null }
                  : s === 'underline'
                    ? { kind: 'underline', style: null }
                    : { kind: 'underline', style: 'squiggly' })}
              >
                <span
                  className={`annotation-style-swatch style-${s}`}
                  style={s === 'highlight'
                    ? { background: `${currentHex}b3` }
                    : { borderBottomColor: currentHex }}
                />
              </button>
            ))}
          </div>
          <span className="markup-sep" />
          <div className="annotation-popup-colors">
            {colors.map(color => (
              <button
                key={color}
                className={`annotation-color-dot${annotation.color === color ? ' active' : ''}`}
                style={{ background: highlightColorHex(color) }}
                title={color}
                aria-label={`Color ${color}`}
                aria-pressed={annotation.color === color}
                onClick={() => patch({ color })}
              >
                {annotation.color === color && <Check size={10} strokeWidth={3} />}
              </button>
            ))}
          </div>
          <span className="markup-sep" />
          <button
            className={`annotation-popup-chip${annotation.global ? ' active' : ''}`}
            onClick={() => patch({ global: !annotation.global })}
            title={annotation.global ? 'Applied to every occurrence — tap to keep only this one' : 'Apply to every occurrence in this book'}
            aria-pressed={!!annotation.global}
          >
            <LibraryBig size={12} /> {annotation.global ? 'Everywhere' : 'Everywhere'}
          </button>
          {editingNote ? (
            <div className="markup-annotation-note-editor">
              <textarea
                autoFocus
                value={noteDraft}
                rows={2}
                placeholder="Write a note…"
                aria-label="Annotation note"
                onChange={e => setNoteDraft(e.target.value)}
              />
              <div className="note-popover-actions">
                <button className="btn ghost small" onClick={() => setEditingNote(false)}>Cancel</button>
                <button className="btn primary small" onClick={saveNote}>Save</button>
              </div>
            </div>
          ) : (
            <button className="annotation-popup-chip note" onClick={() => { setNoteDraft(annotation.note ?? ''); setEditingNote(true) }} title={annotation.note ?? 'Add note'}>
              <StickyNote size={12} /> {annotation.note ? annotation.note : 'Note'}
            </button>
          )}
          <span className="markup-sep" />
          {confirmDelete ? (
            <button
              className="annotation-delete-confirm"
              onClick={onAnnotationDelete}
              title="Delete this annotation — click again to confirm"
              autoFocus
            >
              <Trash2 size={12} /> Delete?
            </button>
          ) : (
            <button className="markup-annotation-delete" onClick={() => {
              setConfirmDelete(true)
              if (deleteResetTimer.current) window.clearTimeout(deleteResetTimer.current)
              deleteResetTimer.current = window.setTimeout(() => { setConfirmDelete(false); deleteResetTimer.current = null }, 3500)
            }} title="Delete annotation" aria-label="Delete annotation">
              <Trash2 size={13} />
            </button>
          )}
          <button className="markup-annotation-close" onClick={onAnnotationClose} title="Close annotation editor" aria-label="Close annotation editor">
            <X size={15} strokeWidth={2} />
          </button>
        </div>
      )}
      {!annotation && <>
      {show('highlight') && (
        <>
          {colors.map(color => (
            <button key={color}
              className="markup-color"
              style={{ background: highlightColorHex(color) }}
              title={`Highlight ${color}`}
              onClick={() => onHighlight(color)}
            />
          ))}
          <span className="markup-sep" />
        </>
      )}
      {show('underline') && (
        <button className="markup-btn" title="Underline" onClick={onUnderline}><Underline size={15} strokeWidth={1.9} /></button>
      )}
      {show('squiggly') && (
        <button className="markup-btn" title="Squiggly underline" onClick={onSquiggly}><Waves size={15} strokeWidth={1.9} /></button>
      )}
      {show('note') && (
        <button className="markup-btn" title="Add note" onClick={onNote}><NotebookPen size={15} strokeWidth={1.9} /></button>
      )}
      {show('copy') && (
        <button className="markup-btn" title="Copy" onClick={onCopy}><Copy size={15} strokeWidth={1.9} /></button>
      )}
      {show('quote') && (
        <button className="markup-btn" title="Make a quote card" onClick={onQuote}><Quote size={15} strokeWidth={1.9} /></button>
      )}
      {(show('lookup') || show('translate')) && <span className="markup-sep" />}
      {show('lookup') && (
        <button className="markup-btn" title="Look up in dictionary" onClick={onLookup}><BookOpen size={15} strokeWidth={1.9} /></button>
      )}
      {show('translate') && (
        <button className="markup-btn" title="Translate" onClick={onTranslate}><Languages size={15} strokeWidth={1.9} /></button>
      )}
      {(show('ai') || show('fix')) && <span className="markup-sep" />}
      {show('ai') && (
        <button className="markup-btn markup-ai" title="Ask the AI assistant" onClick={onAskAI}><Sparkles size={15} strokeWidth={1.9} /></button>
      )}
      {show('fix') && (
        <button className="markup-btn markup-fix" title="Proofread / fix this text" onClick={onFix}><Wrench size={15} strokeWidth={1.9} /></button>
      )}
      {show('tts') && (
        <>
          <span className="markup-sep" />
          <button className="markup-btn markup-tts" title="Read from here" onClick={onTTS}><Play size={14} strokeWidth={2} /></button>
        </>
      )}
      {onClose && (
        <>
          <span className="markup-sep" />
          <button className="markup-btn markup-dismiss" title="Dismiss" aria-label="Dismiss selection toolbar" onClick={onClose}>
            <X size={15} strokeWidth={2} />
          </button>
        </>
      )}
      </>}
    </div>
  )
}
