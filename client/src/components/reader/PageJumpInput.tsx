import { useEffect, useRef, useState } from 'react'

interface Props {
  page: number
  total: number
  onJump: (page: number) => void
}

// Editable "94 / 251" progress label (ported UX from Readest's PageJumpInput):
// click selects the page portion so a target page can be typed over it; Enter
// jumps, Escape/blur cancels. An invisible sizer span reserves the width so
// toggling edit mode never shifts the surrounding layout.
export function PageJumpInput({ page, total, onJump }: Props) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [selectLength, setSelectLength] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) return
    const raf = requestAnimationFrame(() => {
      inputRef.current?.setSelectionRange(0, selectLength)
    })
    return () => cancelAnimationFrame(raf)
  }, [editing, selectLength])

  const clamped = Math.min(total, Math.max(1, Math.round(page)))
  const label = `${clamped} / ${total}`

  const commitDraft = () => {
    const match = draft.match(/^\s*(\d+)\s*(?:\/\s*\d*\s*)?$/)
    const n = match ? Number.parseInt(match[1]!, 10) : Number.NaN
    if (!Number.isNaN(n) && n > 0) onJump(n)
    setEditing(false)
    inputRef.current?.blur()
  }

  const text = editing ? draft : label

  return (
    <span className={`page-jump${editing ? ' editing' : ''}`}>
      <span aria-hidden="true" className="page-jump-sizer">{text}</span>
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        enterKeyHint="go"
        title="Go to page"
        aria-label="Go to page"
        value={text}
        onFocus={() => {
          setDraft(`${clamped} / ${total}`)
          setSelectLength(String(clamped).length)
          setEditing(true)
        }}
        onBlur={() => setEditing(false)}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Enter') commitDraft()
          else if (e.key === 'Escape') {
            setEditing(false)
            inputRef.current?.blur()
          }
        }}
      />
    </span>
  )
}
