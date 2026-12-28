import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderOpen, CheckSquare } from 'lucide-react'
import type { BookGroup } from '../hooks/useLibrary'

interface Props {
  x: number
  y: number
  group: BookGroup
  onOpen: () => void
  onSelect: () => void
  onClose: () => void
}

const PADDING = 8

export function GroupContextMenu({ x, y, group, onOpen, onSelect, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const fitsRight = x + width <= window.innerWidth - PADDING
    const left = Math.max(PADDING, fitsRight ? x : x - width)
    const fitsBelow = y + height <= window.innerHeight - PADDING
    const top = Math.max(PADDING, fitsBelow ? y : y - height)
    setPlacement({ left, top })
  }, [x, y])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // the measured node must mount before placement can resolve, so always
  // render (hidden until measured) instead of returning null — see
  // BookContextMenu for the same pattern
  return (
    <>
      <div className="ctx-backdrop" onMouseDown={onClose} />
      <div
        ref={menuRef}
        className="ctx-menu"
        style={{ left: placement?.left ?? x, top: placement?.top ?? y, visibility: placement ? 'visible' : 'hidden' }}
        role="menu"
      >
        <div className="ctx-empty" title={group.name}>{group.name}</div>
        <div className="ctx-sep" />
        <button className="ctx-item" role="menuitem" onClick={() => { onClose(); onOpen() }}>
          <span className="ctx-label">Open group</span>
          <span className="ctx-check"><FolderOpen size={13} /></span>
        </button>
        <button className="ctx-item" role="menuitem" onClick={() => { onClose(); onSelect() }}>
          <span className="ctx-label">Select all {group.books.length} books</span>
          <span className="ctx-check"><CheckSquare size={13} /></span>
        </button>
      </div>
    </>
  )
}
