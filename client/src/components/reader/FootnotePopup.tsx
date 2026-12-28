import { useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import 'foliate-js/view.js'
import { FootnoteHandler } from 'foliate-js/footnotes.js'
import { buildReaderCSS } from '../../settings'
import type { ReaderSettings } from '../../types'
import type { FolViewElement } from '../../lib/foliate'

interface Props {
  book: unknown
  anchor: HTMLAnchorElement
  href: string
  settings: ReaderSettings
  isDark: boolean
  /** uploaded fonts must ride along or the footnote doc can't render them */
  fonts: { id: string; name: string; mime: string }[]
  onClose: () => void
}

export function FootnotePopup({ book, anchor, href, settings, isDark, fonts, onClose }: Props) {
  const [handler] = useState(() => new FootnoteHandler())
  const contentRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<FolViewElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null)
  // the wrap is null on first render so the old code ALWAYS measured 384px —
  // measure lazily once mounted (state, so the popup re-renders positioned)
  const [wrapWidth, setWrapWidth] = useState(400)
  useEffect(() => {
    if (wrapRef.current) setWrapWidth(wrapRef.current.clientWidth)
  }, [])
  const width = Math.min(360, wrapWidth - 16)

  useEffect(() => {
    let closed = false
    const onBeforeRender = (e: Event) => {
      const v = (e as CustomEvent).detail.view as FolViewElement
      viewRef.current = v
      const r = v.renderer
      if (!r) return
      r.setAttribute('flow', 'scrolled')
      r.setAttribute('no-preload', '')
      r.setAttribute('no-background', '')
      // ONE `margin` attribute, not margin-top/right/bottom/left: the paginator's
      // observedAttributes only contains `margin`, so the per-side names are
      // silently ignored and `--_margin` keeps its 48px default — that leaves a
      // 48px header and footer grid row inside the popup and pushes the note
      // body below the visible area.
      r.setAttribute('margin', '0px')
      r.setAttribute('gap', '0%')
      r.setStyles?.(buildReaderCSS(settings, isDark, fonts))
      contentRef.current?.replaceChildren(v)
    }
    const onRender = () => {
      const wrap = wrapRef.current
      if (!wrap || closed) return
      const wrapRect = wrap.getBoundingClientRect()
      // re-measure at position time: the render above may have changed the
      // wrap size (orientation, chrome show/hide between tap and load)
      const w = Math.min(360, wrap.clientWidth - 16)
      const frame = anchor.ownerDocument.defaultView?.frameElement as HTMLElement | null
      const fr = frame?.getBoundingClientRect()
      const ar = anchor.getBoundingClientRect()
      const cx = (fr?.left ?? 0) + ar.left + ar.width / 2
      const top = (fr?.top ?? 0) + ar.top
      const belowY = top + ar.height + 8
      const above = belowY + 220 > wrapRect.height + 8
      const left = Math.min(Math.max(cx - w / 2 - wrapRect.left, 8), wrapRect.width - w - 8)
      const popupTop = above
        ? Math.max(8, top - wrapRect.top - 8 - 220)
        : belowY - wrapRect.top
      setPos({ left, top: popupTop, above })
    }
    handler.addEventListener('before-render', onBeforeRender)
    handler.addEventListener('render', onRender)

    const ev = new CustomEvent('link', {
      detail: { a: anchor, href, follow: true },
      cancelable: true,
    })
    handler.handle(book, ev)?.catch(err => {
      console.warn('Footnote failed to load', err)
      if (!closed) onClose()
    })

    return () => {
      closed = true
      handler.removeEventListener('before-render', onBeforeRender)
      handler.removeEventListener('render', onRender)
      const v = viewRef.current
      if (v) {
        v.close()
        v.remove()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="footnote-root" ref={wrapRef}>
      <div className="footnote-backdrop" onMouseDown={onClose} />
      {/* the popup shell — and the content container the foliate view mounts
          into — must exist BEFORE foliate dispatches `before-render`, which it
          does before the iframe load that produces `render` (and therefore
          `pos`). Gating the container on `pos` left `contentRef.current` null,
          so `replaceChildren(v)` silently no-opped and the note stayed an
          empty spinner over a detached view. Only the position waits on `pos`;
          the spinner is a sibling of the container so React never reconciles
          the node foliate owns. */}
      <div
        className={`footnote-popup${pos?.above ? ' above' : ''}${pos ? '' : ' footnote-loading'}`}
        style={pos ? { left: pos.left, top: pos.top, width } : { width }}
      >
        <header className="footnote-header">
          <span>Footnote</span>
          <button className="modal-close" onClick={onClose} title="Close footnote" aria-label="Close footnote"><X size={15} /></button>
        </header>
        <div className="footnote-content" ref={contentRef} />
        {!pos && (
          <div className="footnote-spinner" role="status" aria-label="Loading footnote">
            <Loader2 size={18} className="spin" />
          </div>
        )}
      </div>
    </div>
  )
}
