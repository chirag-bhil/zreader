import { memo, useEffect, useRef, useState } from 'react'
import type { FolViewElement, TOCItem } from '../../lib/foliate'

interface Props {
  view: FolViewElement
  currentIndex?: number | null
}

function TocList({ items, activeHref, onSelect }: {
  items: TOCItem[]
  activeHref: string | null
  onSelect: (item: TOCItem) => void
}) {
  return (
    <ul className="toc-list">
      {items.map((item, i) => (
        <li key={`${item.href ?? ''}-${i}`}>
          <button
            className={`toc-item${activeHref === item.href ? ' active' : ''}`}
            onClick={() => onSelect(item)}
          >
            {item.label}
          </button>
          {item.subitems && item.subitems.length > 0 && (
            <TocList items={item.subitems} activeHref={activeHref} onSelect={onSelect} />
          )}
        </li>
      ))}
    </ul>
  )
}

export const TocPanel = memo(function TocPanel({ view, currentIndex }: Props) {
  const [items, setItems] = useState<TOCItem[]>([])
  const [activeHref, setActiveHref] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setItems(view.book?.toc ?? [])
    setActiveHref(null)
  }, [view])

  useEffect(() => {
    const onRelocate = (e: Event) => {
      const href = (e as CustomEvent).detail?.tocItem?.href
      if (typeof href === 'string') setActiveHref(href)
    }
    view.addEventListener('relocate', onRelocate)
    return () => view.removeEventListener('relocate', onRelocate)
  }, [view])

  useEffect(() => {
    const el = listRef.current?.querySelector('.toc-item.active')
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeHref])

  useEffect(() => {
    if (currentIndex == null || !items.length) return
    let bestHref: string | null = null
    let bestIndex = -1
    const find = (entries: TOCItem[]) => {
      for (const item of entries) {
        try {
          if (item.href) {
            const idx = view.resolveNavigation(item.href)?.index
            if (idx === currentIndex) { bestHref = item.href; return true }
            if (idx != null && idx <= currentIndex && idx > bestIndex) {
              bestIndex = idx
              bestHref = item.href
            }
          }
        } catch { /* ignore malformed TOC links */ }
        if (item.subitems?.length) {
          if (find(item.subitems)) return true
        }
      }
      return false
    }
    find(items)
    if (bestHref) setActiveHref(bestHref)
  }, [currentIndex, items, view])

  const select = (item: TOCItem) => {
    if (!item.href) return
    // a broken TOC href must not leave an unhandled rejection
    void view.goTo(item.href).catch(() => {})
  }

  if (!items.length)
    return <p className="sidebar-empty">No table of contents for this book.</p>

  return (
    <div className="toc" ref={listRef}>
      <TocList items={items} activeHref={activeHref} onSelect={select} />
    </div>
  )
})
