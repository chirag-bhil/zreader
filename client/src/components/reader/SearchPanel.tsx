import { memo, useEffect, useRef, useState } from 'react'
import type { FolViewElement, SearchChapterYield, SearchMatch } from '../../lib/foliate'

type Status = 'idle' | 'searching' | 'done'

interface Props {
  view: FolViewElement
  active: boolean
  /** current section index — lets "This chapter" scope the search */
  currentIndex?: number | null
}

interface Excerpt {
  pre: string
  match: string
  post: string
}

function toExcerpt(html: unknown): Excerpt {
  if (html && typeof html === 'object') {
    const { pre, match, post } = html as { pre?: unknown; match?: unknown; post?: unknown }
    const clean = (v: unknown) =>
      typeof v === 'string' ? v.replace(/<[^>]*>/g, '') : String(v ?? '')
    return { pre: clean(pre), match: clean(match), post: clean(post) }
  }
  const s = typeof html === 'string' ? html : String(html ?? '')
  const text = s.replace(/<[^>]*>/g, '')
  return { pre: text.slice(0, 90), match: '', post: '' }
}

function ExcerptText({ html }: { html: unknown }) {
  const { pre, match, post } = toExcerpt(html)
  return (
    <>
      {pre}{match && <span className="search-match">{match}</span>}{post}
    </>
  )
}

export const SearchPanel = memo(function SearchPanel({ view, active, currentIndex }: Props) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'book' | 'chapter'>('book')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWords, setWholeWords] = useState(false)
  const [chapters, setChapters] = useState<SearchChapterYield[]>([])
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState(0)
  const [activeCfi, setActiveCfi] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const tokenRef = useRef(0)
  const jumpIndexRef = useRef(0)
  const resultsRef = useRef<SearchMatch[]>([])

  useEffect(() => {
    if (active) inputRef.current?.focus()
  }, [active])

  // a finished search re-runs when scope/case/whole-words change
  useEffect(() => {
    if (status === 'done' && query.trim()) void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, matchCase, wholeWords])

  // ...and when the chapter moves, but only for a chapter-scoped search. A
  // whole-book search doesn't depend on where the reader is, so restarting
  // it there just rebuilds the result list and resets the Enter/next
  // position every time a page turn crosses into a new section.
  useEffect(() => {
    if (scope !== 'chapter' || status !== 'done' || !query.trim()) return
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex])

  useEffect(() => () => view.clearSearch(), [view])

  const clear = () => {
    tokenRef.current++
    view.clearSearch()
    setQuery('')
    setChapters([])
    setActiveCfi(null)
    setStatus('idle')
    setProgress(0)
    resultsRef.current = []
    jumpIndexRef.current = 0
  }

  const run = async () => {
    const q = query.trim()
    if (!q) return
    tokenRef.current++
    const token = tokenRef.current
    view.clearSearch()
    resultsRef.current = []
    jumpIndexRef.current = 0
    setChapters([])
    setActiveCfi(null)
    setProgress(0)
    setStatus('searching')
    const found: SearchChapterYield[] = []
    const flatList: SearchMatch[] = []
    try {
      for await (const res of view.search({
        query: q,
        index: scope === 'chapter' && currentIndex != null ? currentIndex : undefined,
        matchCase,
        matchWholeWords: wholeWords,
      })) {
        if (token !== tokenRef.current) return
        if (typeof res === 'string') break
        if ('subitems' in res) {
          found.push({ label: res.label, subitems: res.subitems })
          resultsRef.current.push(...res.subitems)
        } else if ('cfi' in res && res.cfi) {
          // chapter-scoped searches yield flat matches (no chapter grouping)
          flatList.push({ cfi: res.cfi, excerpt: res.excerpt })
        } else if ('progress' in res && res.progress != null) {
          setProgress(res.progress)
        }
      }
    } catch (err) {
      console.error('Search failed', err)
    }
    if (token === tokenRef.current) {
      if (flatList.length) {
        resultsRef.current.push(...flatList)
        found.push({ label: 'This chapter', subitems: flatList })
      }
      setChapters(found)
      setStatus('done')
    }
  }

  const jump = (cfi: string) => {
    setActiveCfi(cfi)
    void view.goTo(cfi)
  }

  const goNext = () => {
    const list = resultsRef.current
    if (!list.length) return
    const i = (jumpIndexRef.current + 1) % list.length
    jumpIndexRef.current = i
    jump(list[i].cfi)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (status === 'done' && resultsRef.current.length) goNext()
    else void run()
  }

  const count = resultsRef.current.length

  return (
    <div className="search-panel">
      <div className="search-input-row">
        <input
          ref={inputRef}
          type="search"
          placeholder="Search in this book…"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button
          className="btn primary"
          onClick={() => void run()}
          disabled={!query.trim() || status === 'searching'}
        >
          Search
        </button>
        {status !== 'idle' && (
          <button className="btn ghost" onClick={clear} title="Clear search">Clear</button>
        )}
      </div>

      <div className="search-options">
        <span className="search-option-seg">
          <button className={`chip${scope === 'book' ? ' active' : ''}`} onClick={() => setScope('book')}>Book</button>
          <button
            className={`chip${scope === 'chapter' ? ' active' : ''}`}
            onClick={() => setScope('chapter')}
            disabled={currentIndex == null}
            title={currentIndex == null ? 'No chapter loaded yet' : 'Search only the current chapter'}
          >Chapter</button>
        </span>
        <label className="search-option-check">
          <input type="checkbox" checked={matchCase} onChange={e => setMatchCase(e.target.checked)} />
          Match case
        </label>
        <label className="search-option-check">
          <input type="checkbox" checked={wholeWords} onChange={e => setWholeWords(e.target.checked)} />
          Whole words
        </label>
      </div>

      {status === 'searching' && (
        <div className="search-status">
          <div className="search-progress">
            <div className="search-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <span>Searching… {Math.round(progress * 100)}%</span>
        </div>
      )}

      {status === 'done' && (
        <p className="search-count">
          {count === 0 ? 'No matches' : `${count} result${count > 1 ? 's' : ''}`}
          {count > 0 && ' — press Enter to jump between them'}
        </p>
      )}

      <div className="search-results">
        {chapters.map((ch, ci) => (
          <section key={ci} className="search-chapter">
            <header className="search-chapter-title">{ch.label || `Chapter ${ci + 1}`}</header>
            {ch.subitems.map((m, mi) => (
              <button
                key={mi}
                className={`search-result${m.cfi === activeCfi ? ' active' : ''}`}
                onClick={() => jump(m.cfi)}
              >
                <span className="search-excerpt">
                  <ExcerptText html={m.excerpt ?? ''} />
                </span>
              </button>
            ))}
          </section>
        ))}
        {status === 'done' && count === 0 && (
          <p className="sidebar-empty">No matches for “{query}”.</p>
        )}
      </div>
    </div>
  )
})