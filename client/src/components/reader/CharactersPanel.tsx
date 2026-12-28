import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpDown, ChevronDown, Eye, EyeOff, Hourglass, Loader2, MessageCircleQuestion, Mic, Pause, Pencil, Play, RefreshCw, Search, Square, Theater, Trash2, Users, Wand2, X } from 'lucide-react'
import {
  autoAssignDialogueVoices, deleteBookCharacter, ensureBookCharacters, estimateCharacterExtraction, extractBookCharacters,
  getDialogueVoices, listBookCharacters, listTTSVoices, saveDialogueVoices,
  synthesizeTTS, updateBookCharacter,
  type BookCharacter, type BookVoiceState, type CharacterExtractionDiagnostic, type TTSVoice,
} from '../../api'
import { haptic } from '../../lib/haptics'
import { serverErrorMessage } from '../../lib/aiErrors'
import { THEATRE_PAUSED } from '../../hooks/useTheatre'
import { spoilerModeLabel, spoilerModeTitle, useAiSpoilers } from '../../hooks/useAiSpoilers'

interface Props {
  bookId: string
  currentSection: number
  language: string | null
  chapterLabel: (sectionIndex: number) => string
  /** walk + push the book text to the index (reused from the chat flow) */
  ensureIndex: (onProgress?: (done: number, total: number) => void) => Promise<void>
  onAskAbout: (character: BookCharacter) => void
  onJumpToSection: (sectionIndex: number) => void
  /** notify the reader that the cast changed (lookup cards refresh) */
  onCastChanged: () => void
  /** notify that theatre voice state changed (flushes TTS audio) */
  onVoicesChanged: () => void
  bgState?: {
    working: boolean
    status: string | null
    quotaHit: boolean
    diagnostic: CharacterExtractionDiagnostic | null
    jobId: string | null
    percent: number | null
    done: number
    total: number
    chapter: string | null
    characters: number
    pacing: { waitMs: number; reason: string } | null
    paused: boolean
  }
  runBgExtraction?: (allowSpoilers: boolean, currentSection: number) => Promise<void>
  controlBgExtraction?: (action: 'pause' | 'resume' | 'stop') => Promise<void>
}

const avatarHue = (name: string): number => {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0
  return Math.abs(hash) % 360
}

export type SortKey = 'alpha' | 'firstSeen' | 'importance' | 'recent' | 'mentions'
const SORT_LABELS: Record<SortKey, string> = {
  alpha: 'A – Z',
  firstSeen: 'First seen',
  importance: 'Importance',
  recent: 'Recently seen',
  mentions: 'Most mentions',
}

/** AI-tracked cast of the book, spoiler-gated to the reader's position,
 *  plus the theatre-mode voice casting (narrator + per-character voices) */
export function CharactersPanel({
  bookId, currentSection, language, chapterLabel, ensureIndex, onAskAbout, onJumpToSection, onCastChanged, onVoicesChanged, bgState, runBgExtraction, controlBgExtraction,
}: Props) {
  const [characters, setCharacters] = useState<BookCharacter[] | null>(null)
  const [extractedThrough, setExtractedThrough] = useState(-1)
  // the same policy the chat uses — one truth for the whole book
  const [allowSpoilers, setAllowSpoilers] = useAiSpoilers(bookId)
  const [localWorking, setLocalWorking] = useState(false)
  const [localStatus, setLocalStatus] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [localQuotaHit, setLocalQuotaHit] = useState(false)
  const [localDiagnostic, setLocalDiagnostic] = useState<CharacterExtractionDiagnostic | null>(null)
  /** what the next extraction would cost — one chapter is one provider
   *  request, and on a free tier that is worth saying out loud */
  const [estimate, setEstimate] = useState<{ note: string; requests: number } | null>(null)
  const [confirmExtract, setConfirmExtract] = useState(false)
  const hasSharedExtraction = !!bgState && !!runBgExtraction
  const working = hasSharedExtraction ? bgState!.working : localWorking
  const status = hasSharedExtraction ? bgState!.status : localStatus
  const quotaHit = hasSharedExtraction ? bgState!.quotaHit : localQuotaHit
  const diagnostic = hasSharedExtraction ? bgState!.diagnostic : localDiagnostic
  const setWorking = hasSharedExtraction ? () => {} : setLocalWorking
  const setStatus = hasSharedExtraction ? () => {} : setLocalStatus
  const setQuotaHit = hasSharedExtraction ? () => {} : setLocalQuotaHit
  const setDiagnostic = hasSharedExtraction ? () => {} : setLocalDiagnostic
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(() => {
    try {
      const v = localStorage.getItem('zr:characters-sort') as SortKey | null
      return v && v in SORT_LABELS ? v : 'importance'
    } catch { return 'importance' }
  })
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editId, setEditId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')

  // theatre voice casting
  const [voiceState, setVoiceState] = useState<BookVoiceState | null>(null)
  const [voices, setVoices] = useState<TTSVoice[]>([])
  const [previewing, setPreviewing] = useState<string | null>(null)
  const previewAudioRef = useRef<HTMLAudioElement | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  // bumped whenever a preview is torn down, so one still synthesizing when
  // it is superseded knows not to play (or keep) its blob
  const previewSeqRef = useRef(0)

  // a Blob URL pins its audio in memory until it is revoked — every preview
  // used to leave one behind for the life of the tab
  const releasePreview = useCallback(() => {
    previewSeqRef.current++
    if (previewAudioRef.current) {
      previewAudioRef.current.onended = null
      previewAudioRef.current.pause()
      previewAudioRef.current = null
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void getDialogueVoices(bookId).then(s => { if (!cancelled) setVoiceState(s) }).catch(() => {})
    void listTTSVoices().then(v => { if (!cancelled) setVoices(v) }).catch(() => {})
    return () => {
      cancelled = true
      releasePreview()
    }
  }, [bookId, releasePreview])

  // voices of the book's language first — a 400-row select is unusable;
  // falls back to everything when the locale pool is tiny. The currently
  // assigned voice is always kept in the list even if it's another locale.
  const voiceChoices = useCallback((selected: string | null): TTSVoice[] => {
    if (!voices.length) return []
    const prefix = (language || 'en').split('-')[0]!.toLowerCase()
    const local = voices.filter(v => v.locale.toLowerCase().startsWith(prefix))
    const pool = local.length >= 2 ? local : voices
    if (selected && !pool.some(v => v.id === selected)) {
      const extra = voices.find(v => v.id === selected)
      if (extra) return [extra, ...pool]
    }
    return pool
  }, [voices, language])

  const stopPreview = useCallback(() => {
    releasePreview()
    setPreviewing(null)
  }, [releasePreview])

  const playPreview = useCallback(async (id: string, name: string, voice: string) => {
    if (previewing === id) { stopPreview(); return }
    stopPreview()
    const seq = previewSeqRef.current
    setActionError(null)
    setPreviewing(id)
    try {
      const res = await synthesizeTTS(`I am ${name}. This is how I sound.`, voice, (voices.find(v => v.id === voice)?.locale ?? language ?? 'en'), 100)
      if (seq !== previewSeqRef.current) return
      const bin = atob(res.audio)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const url = URL.createObjectURL(new Blob([bytes], { type: res.mime }))
      previewUrlRef.current = url
      const audio = new Audio(url)
      previewAudioRef.current = audio
      audio.onended = stopPreview
      await audio.play()
    } catch {
      if (seq !== previewSeqRef.current) return
      releasePreview()
      setPreviewing(null)
      setActionError('Could not play the voice preview.')
    }
  }, [previewing, stopPreview, releasePreview, voices, language])

  const patchVoices = useCallback(async (patch: Parameters<typeof saveDialogueVoices>[1]) => {
    setActionError(null)
    try {
      const next = await saveDialogueVoices(bookId, patch)
      setVoiceState(next)
      onVoicesChanged()
      return next
    } catch {
      setActionError('Could not save the voice setting.')
      return null
    }
  }, [bookId, onVoicesChanged])

  const setCharacterVoice = useCallback((charId: string, voice: string) => {
    const current = voiceState?.voices ?? {}
    const next = { ...current }
    if (voice) next[charId] = { voice }
    else delete next[charId]
    void patchVoices({ voices: next })
  }, [voiceState, patchVoices])

  const setNarratorVoice = useCallback((voice: string) => {
    void patchVoices({ narratorVoice: voice || null })
  }, [patchVoices])

  const runAutoAssign = useCallback(async () => {
    haptic(8)
    setActionError(null)
    try {
      const next = await autoAssignDialogueVoices(bookId)
      setVoiceState(next)
      onVoicesChanged()
    } catch (err) {
      // say what actually failed — every error used to be blamed on a missing
      // cast, even a network drop or an exhausted provider
      setActionError(serverErrorMessage(err, 'Could not assign voices — check the server connection and try again.'))
    }
  }, [bookId])

  const refreshAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => { refreshAbortRef.current?.abort() }, [])

  const refresh = useCallback((gateSection?: number) => {
    refreshAbortRef.current?.abort()
    const controller = new AbortController()
    refreshAbortRef.current = controller
    void listBookCharacters(bookId, allowSpoilers ? undefined : gateSection, controller.signal)
      .then(r => {
        if (controller.signal.aborted) return
        setCharacters(r.characters)
        setExtractedThrough(r.extractedThrough)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        // a failed load must not render as an EMPTY cast — that reads as
        // "no characters tracked yet" and hides real data
        setActionError('Could not load the character list — check the server connection.')
      })
  }, [bookId, allowSpoilers])

  useEffect(() => { refresh(currentSection) }, [refresh, currentSection])
  useEffect(() => {
    if (hasSharedExtraction && !bgState?.working && bgState?.status) refresh(currentSection)
  }, [hasSharedExtraction, bgState?.working, bgState?.status, refresh, currentSection])

  // the cast fills itself: one finished chapter, at most once per
  // (book, section), never while an explicit extraction is running
  const backfilledRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (characters === null || characters.length > 0) return
    if (currentSection < 0) return
    if (working) return
    const key = `${bookId}:${currentSection}`
    if (backfilledRef.current.has(key)) return
    backfilledRef.current.add(key)
    let settled = false
    void (async () => {
      try {
        const r = await ensureBookCharacters(bookId, currentSection, allowSpoilers)
        if (settled) return
        settled = true
        if (r.characters.length) {
          setCharacters(r.characters)
          // keep extractedThrough in step with the table
          setExtractedThrough(prev => Math.max(prev, currentSection - 1))
        }
      } catch {
        settled = true
        // best-effort: the empty state explains itself; never surface a
        // provider error for something the reader did not ask for
      }
    })()
    return () => {
      // a StrictMode remount tears this run down before it settles, so the
      // key is forgotten and the second mount retries once; a completed
      // request keeps its key and is never repeated
      if (!settled) backfilledRef.current.delete(key)
      settled = true
    }
  }, [characters, bookId, currentSection, allowSpoilers, working])

  // the server extracts at most 2 chapters per call and only advances its
  // cursor on success — this loop drives the walk chapter-by-chapter with
  // live progress, so a whole-book catch-up can't hit the request timeout
  // and free-tier hiccups get retried by the next iteration
  const runExtraction = async () => {
    setActionError(null)
    if (hasSharedExtraction) {
      void runBgExtraction!(allowSpoilers, currentSection)
      return
    }
    if (working) return
    setWorking(true)
    setStatus('Preparing the book…')
    setQuotaHit(false)
    setDiagnostic(null)
    try {
      await ensureIndex()
      let done = 0
      let failed = 0
      let through = -1
      let lastSection: number | null = null
      let quota = false
      const scope = allowSpoilers ? 'walk' as const : 'section' as const
      for (;;) {
        setStatus(done > 0
          ? `Extracting… ${done} chapter${done === 1 ? '' : 's'} done${failed ? `, ${failed} failed` : ''}`
          : 'Reading chapters…')
        const result = await extractBookCharacters(bookId, currentSection, allowSpoilers, scope)
        through = Math.max(through, result.throughSection)
        lastSection = result.section ?? lastSection
        if (result.quotaExhausted) { quota = true; break }
        if (result.error && result.error !== 'quota') {
          setStatus(`Extraction stopped: ${result.error}`)
          break
        }
        done += result.extractedSections
        failed += result.failedSections
        if (result.diagnostic) {
          setDiagnostic(result.diagnostic)
          setStatus(result.diagnostic.title)
          if (result.diagnostic.code === 'quota') setQuotaHit(true)
          break
        }
        if (result.extractedSections > 0) refresh(allowSpoilers ? undefined : currentSection)
        // nothing extracted AND nothing newly done: either everything is
        // already extracted (extractedSections 0) or the same chapter kept
        // failing (no cursor move) — stop instead of looping forever
        if (result.extractedSections === 0) break
      }
      if (quota) {
        setQuotaHit(true)
        setStatus(null)
      } else if (done > 0) {
        const where = lastSection != null
          ? `Found characters in ${chapterLabel(lastSection)}`
          : `Found characters through ${chapterLabel(through)}`
        setStatus(`${where}${failed ? ` · ${failed} chapter${failed === 1 ? '' : 's'} failed (retry later)` : ''}`)
      } else if (failed > 0) {
        setStatus(`${failed} chapter${failed === 1 ? '' : 's'} could not be read — try again shortly.`)
      }
      refresh(allowSpoilers ? undefined : currentSection)
      onCastChanged()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Character extraction request failed.'
      const quotaFailure = /quota|insufficient.*credit/i.test(message)
      setDiagnostic(quotaFailure
        ? { code: 'quota', title: 'AI quota or credits exhausted', message: 'The provider could not accept the extraction request.' }
        : { code: 'network', title: 'Character extraction request failed', message: 'The app could not complete the request to the AI server.', detail: message })
      if (quotaFailure) setQuotaHit(true)
      else setStatus('Character extraction request failed.')
    } finally {
      setWorking(false)
    }
  }

  const saveEdit = async (id: string) => {
    setActionError(null)
    const patch: { name?: string; description?: string } = {}
    if (editName.trim()) patch.name = editName.trim()
    patch.description = editDesc.trim()
    try {
      await updateBookCharacter(bookId, id, patch)
      setEditId(null)
      refresh(allowSpoilers ? undefined : currentSection)
      onCastChanged()
    } catch {
      setActionError('Could not save the edit.')
    }
  }

  const removeCharacter = async (id: string) => {
    setActionError(null)
    haptic(8)
    try {
      await deleteBookCharacter(bookId, id)
      setCharacters(prev => (prev ?? []).filter(c => c.id !== id))
      if (voiceState?.voices[id]) {
        const next = { ...voiceState.voices }
        delete next[id]
        setVoiceState({ ...voiceState, voices: next })
        void patchVoices({ voices: next })
      }
      onCastChanged()
    } catch {
      setActionError('Could not remove the character.')
    }
  }

  useEffect(() => {
    try { localStorage.setItem('zr:characters-sort', sortKey) } catch {}
  }, [sortKey])

  // what the next extraction would cost — fetched, never guessed
  useEffect(() => {
    let cancelled = false
    void estimateCharacterExtraction(bookId, currentSection, allowSpoilers)
      .then(value => { if (!cancelled) setEstimate(value) })
      .catch(() => { if (!cancelled) setEstimate(null) })
    return () => { cancelled = true }
  }, [bookId, currentSection, allowSpoilers])

  const filteredSorted = useMemo(() => {
    if (!characters) return null
    const q = query.trim().toLowerCase()
    let list = q
      ? characters.filter(c => `${c.name} ${c.aliases.join(' ')} ${c.description}`.toLowerCase().includes(q))
      : characters.slice()
    list.sort((a, b) => {
      switch (sortKey) {
        case 'alpha': return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        case 'firstSeen': return (a.firstSection ?? 9999) - (b.firstSection ?? 9999) || a.name.localeCompare(b.name)
        case 'recent': return (b.lastSection ?? b.firstSection ?? -1) - (a.lastSection ?? a.firstSection ?? -1) || b.mentionCount - a.mentionCount
        case 'mentions': return b.mentionCount - a.mentionCount || a.name.localeCompare(b.name)
        case 'importance': {
          const score = (c: BookCharacter) => c.mentionCount * 8 + (c.lastSection ?? c.firstSection ?? 0) * 0.6 + c.appearances.length * 2
          return score(b) - score(a) || a.name.localeCompare(b.name)
        }
        default: return 0
      }
    })
    return list
  }, [characters, query, sortKey])

  if (characters === null) {
    return (
      <div className="characters-panel">
        <p className="sidebar-empty" role="status">Loading characters…</p>
      </div>
    )
  }

  return (
    <div className="characters-panel">
      <div className="characters-toolbar">
        <span className="characters-title"><Users size={14} /> Cast of the book</span>
        <div className="characters-tools">
          <button
            className={`ai-reach-toggle${allowSpoilers ? ' full' : ''}`}
            onClick={() => { setAllowSpoilers(!allowSpoilers); haptic(6) }}
            title={spoilerModeTitle(allowSpoilers)}
            aria-label={spoilerModeTitle(allowSpoilers)}
            aria-pressed={allowSpoilers}
          >{allowSpoilers ? <Eye size={13} /> : <EyeOff size={13} />}<span>{spoilerModeLabel(allowSpoilers)}</span></button>
          <button
            className="btn ghost icon-btn"
            onClick={() => setConfirmExtract(true)}
            disabled={working}
            title={allowSpoilers
              ? 'Extract the cast from every chapter up to here'
              : 'Extract the cast from the chapter you are reading'}
            aria-label="Extract characters"
          >{working ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}</button>
        </div>
      </div>

      {/* what the extraction will cost — one chapter is one provider request,
          and on a free tier that is worth saying before it starts */}
      {estimate && !working && (
        <p className="characters-estimate">
          <Hourglass size={12} />
          {estimate.note}
          {estimate.requests > 1 ? ' — your provider may limit how many you can make.' : ''}
        </p>
      )}
      {confirmExtract && !working && (
        <div className="characters-confirm" role="group" aria-label="Confirm extraction">
          <span>
            {estimate
              ? `Extract the cast now? ${estimate.note}.`
              : 'Extract the cast now?'}
          </span>
          <button className="chip" onClick={() => setConfirmExtract(false)}>Cancel</button>
          <button className="chip" onClick={() => { setConfirmExtract(false); void runExtraction() }}>Extract</button>
        </div>
      )}

      {status && !diagnostic && <p className="characters-status" role="status">{status}</p>}

      {/* live progress: a percentage, the chapter being read, and the cast as it
          grows — instead of one line of text until the whole walk finishes */}
      {bgState && (bgState.working || bgState.paused) && bgState.total > 0 && (
        <div className="cast-progress">
          <div className="cast-progress-head">
            <span>
              Chapter {Math.min(bgState.done + 1, bgState.total)} of {bgState.total}
              {bgState.percent != null && ` · ${bgState.percent}%`}
            </span>
            {bgState.characters > 0 && (
              <span className="cast-progress-count">
                {bgState.characters} character{bgState.characters === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <div className="cast-progress-track">
            <div
              className="cast-progress-fill"
              style={{ width: `${bgState.percent ?? 0}%` }}
            />
          </div>
          {bgState.chapter && <p className="cast-progress-chapter">Read {bgState.chapter}</p>}
          {bgState.pacing && (
            <p className="cast-progress-pacing">
              <Hourglass size={12} />
              Waiting {Math.ceil(bgState.pacing.waitMs / 1000)}s — {bgState.pacing.reason}
            </p>
          )}
          {controlBgExtraction && (
            <div className="cast-progress-actions">
              <button className="chip" onClick={() => void controlBgExtraction(bgState.paused ? 'resume' : 'pause')}>
                {bgState.paused ? <Play size={11} /> : <Pause size={11} />} {bgState.paused ? 'Resume' : 'Pause'}
              </button>
              <button className="chip" onClick={() => void controlBgExtraction('stop')}>
                <Square size={10} /> Stop
              </button>
            </div>
          )}
        </div>
      )}

      {diagnostic && (
        <div className={`characters-alert characters-alert-${diagnostic.code}`} role="alert">
          <strong>{diagnostic.title}</strong>
          <span>{diagnostic.message}</span>
          {diagnostic.detail && <code>{diagnostic.detail}</code>}
          <small>
            {diagnostic.provider && `Provider: ${diagnostic.provider}`}
            {diagnostic.model && ` · Model: ${diagnostic.model}`}
            {diagnostic.httpStatus != null && ` · HTTP ${diagnostic.httpStatus}`}
            {diagnostic.retryAfterSeconds != null && ` · Retry after ${diagnostic.retryAfterSeconds}s`}
          </small>
        </div>
      )}

      {actionError && (
        <div className="characters-alert characters-alert-provider" role="alert">
          <span>{actionError}</span>
        </div>
      )}

      {characters.length > 0 && (
        <div className="characters-controls">
          <label className="characters-search" aria-label="Filter characters">
            <Search size={14} aria-hidden />
            <input
              type="search"
              placeholder="Filter by name, alias, or description…"
              value={query}
              onChange={e => setQuery(e.target.value)}
              aria-label="Filter characters"
            />
            {query && (
              <button className="characters-search-clear" onClick={() => setQuery('')} aria-label="Clear filter">
                <X size={13} />
              </button>
            )}
          </label>
          <label className="characters-sort-wrap" aria-label="Sort characters">
            <ArrowUpDown size={12} aria-hidden />
            <select
              className="characters-sort"
              value={sortKey}
              onChange={e => setSortKey(e.target.value as SortKey)}
              aria-label="Sort characters"
            >
              {(Object.keys(SORT_LABELS) as SortKey[]).map(k => (
                <option key={k} value={k}>{SORT_LABELS[k]}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {characters.length > 0 && (
        <p className="characters-count" aria-live="polite">
          {filteredSorted?.length === characters.length
            ? `${characters.length} character${characters.length === 1 ? '' : 's'}`
            : filteredSorted?.length
              ? `Showing ${filteredSorted.length} of ${characters.length}`
              : `No matches for “${query.trim()}”`}
        </p>
      )}

      {!THEATRE_PAUSED && (
      <div className="characters-voices">
        <span className="characters-voices-title"><Theater size={14} /> Theatre voices</span>
        <div className="character-voice-row">
          <Mic size={13} className="character-voice-icon" aria-hidden />
          <select
            className="character-voice-select"
            value={voiceState?.narratorVoice ?? ''}
            onChange={e => setNarratorVoice(e.target.value)}
            title="Voice that reads everything that is not dialogue"
            aria-label="Narrator voice"
          >
            <option value="">Reader’s voice (default)</option>
            {voiceChoices(voiceState?.narratorVoice ?? null).map(v => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
          {voiceState?.narratorVoice && (
            <button
              className="btn ghost icon-btn"
              onClick={() => void playPreview('narrator', 'The narrator', voiceState.narratorVoice!)}
              title={previewing === 'narrator' ? 'Stop preview' : 'Preview narrator voice'}
              aria-label="Preview narrator voice"
            >{previewing === 'narrator' ? <Square size={13} /> : <Play size={13} />}</button>
          )}
        </div>
        <button
          className="chip"
          onClick={() => void runAutoAssign()}
          disabled={!characters?.length}
          title={characters?.length ? 'Give every character a distinct voice from this book’s language' : 'Extract the cast first'}
        >
          <Wand2 size={12} /> Auto-assign voices
        </button>
      </div>
      )}

      {quotaHit && !diagnostic && (
        <p className="characters-quota">
          The AI provider is out of quota — extraction paused. Your reading is
          unaffected; try again later or switch providers in AI settings.
        </p>
      )}

      {characters.length > 0 && extractedThrough < 0 && (
        <p className="characters-status">
          Names found in the text you have read — descriptions appear as you
          continue.
        </p>
      )}

      {characters.length === 0 ? (
        <div className="characters-empty">
          {currentSection === 0 ? (
            <p className="sidebar-empty">
              No characters yet. Read the first chapter and the cast builds
              itself from here.
            </p>
          ) : (
            <>
              <p className="sidebar-empty">
                No characters tracked for the chapters you have read yet.
                Reopen this tab after the next chapter, or extract the cast now.
              </p>
              <button className="btn small" onClick={() => void runExtraction()} disabled={working}>
                {working ? 'Extracting…' : 'Extract the chapters I have read'}
              </button>
            </>
          )}
        </div>
      ) : filteredSorted?.length === 0 ? (
        <div className="characters-empty">
          <p className="sidebar-empty">No matches for “{query.trim()}”.</p>
          <button className="chip" onClick={() => setQuery('')}>Clear filter</button>
        </div>
      ) : (
        <ul className="characters-list">
          {filteredSorted!.map(c => {
            const expanded = expandedId === c.id
            return (
              <li key={c.id} className={`character-row${expanded ? ' expanded' : ''}`}>
                <button
                  className="character-row-main"
                  onClick={() => { haptic(5); setExpandedId(expanded ? null : c.id) }}
                  aria-expanded={expanded}
                >
                  <span className="character-avatar" style={{ background: `hsl(${avatarHue(c.name)} 45% 42%)` }}>
                    {c.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="character-info">
                    <span className="character-name">
                      {c.name}
                      {c.userEdited && <span className="character-edited" title="You edited this entry">✦</span>}
                    </span>
                    {c.aliases.length > 0 && (
                      <span className="character-aliases">{c.aliases.slice(0, 3).join(' · ')}</span>
                    )}
                    <span className="character-desc">{c.description || 'No description yet.'}</span>
                    <span className="character-meta">
                      {c.firstSection != null ? `First seen in ${chapterLabel(c.firstSection)}` : 'Not mapped'}
                      {c.lastSection != null ? ` · last seen in ${chapterLabel(c.lastSection)}` : ''}
                    </span>
                  </span>
                  <ChevronDown size={15} className={`character-chevron${expanded ? ' open' : ''}`} />
                </button>
                {expanded && (
                  <div className="character-detail">
                    {editId === c.id ? (
                      <div className="character-edit">
                        <input
                          className="character-edit-name"
                          value={editName}
                          placeholder="Name"
                          onChange={e => setEditName(e.target.value)}
                        />
                        <textarea
                          className="character-edit-desc"
                          rows={4}
                          placeholder="Who they are (spoiler-safe)"
                          value={editDesc}
                          onChange={e => setEditDesc(e.target.value)}
                        />
                        <div className="character-edit-actions">
                          <button className="btn primary small" onClick={() => void saveEdit(c.id)}>Save</button>
                          <button className="btn ghost small" onClick={() => setEditId(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="character-detail-desc">{c.description || 'No description yet.'}</p>
                        {c.appearances.length > 0 && (
                          <div className="character-appearances">
                            <span className="character-appearances-label">Appears in</span>
                            <div className="character-appearances-list">
                              {c.appearances.slice(0, 12).map(a => (
                                <button key={a.section_index} className="chip"
                                  onClick={() => onJumpToSection(a.section_index)}
                                  title={`Jump to ${chapterLabel(a.section_index)}`}
                                >
                                  {chapterLabel(a.section_index)}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        <div className="character-actions">
                          <button className="chip" onClick={() => onAskAbout(c)}>
                            <MessageCircleQuestion size={12} /> Ask AI
                          </button>
                          <button className="chip" onClick={() => {
                            setEditId(c.id)
                            setEditName(c.name)
                            setEditDesc(c.description)
                          }}>
                            <Pencil size={12} /> Edit
                          </button>
                          <button className="chip danger" onClick={() => void removeCharacter(c.id)} title="Remove this entry">
                            <Trash2 size={12} /> Remove
                          </button>
                        </div>
                        {!THEATRE_PAUSED && (
                        <div className="character-voice-row character-voice-cast">
                          <Theater size={13} className="character-voice-icon" aria-hidden />
                          <select
                            className="character-voice-select"
                            value={voiceState?.voices[c.id]?.voice ?? ''}
                            onChange={e => setCharacterVoice(c.id, e.target.value)}
                            title="Voice that reads this character’s dialogue"
                            aria-label={`Voice for ${c.name}`}
                          >
                            <option value="">Narrator voice</option>
                            {voiceChoices(voiceState?.voices[c.id]?.voice ?? null).map(v => (
                              <option key={v.id} value={v.id}>{v.name}</option>
                            ))}
                          </select>
                          {voiceState?.voices[c.id] && (
                            <button
                              className="btn ghost icon-btn"
                              onClick={() => void playPreview(c.id, c.name, voiceState.voices[c.id]!.voice)}
                              title={previewing === c.id ? 'Stop preview' : 'Preview voice'}
                              aria-label={`Preview ${c.name} voice`}
                            >{previewing === c.id ? <Square size={13} /> : <Play size={13} />}</button>
                          )}
                        </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <p className="characters-note">
        {extractedThrough >= 0
          ? `Extracted through ${chapterLabel(extractedThrough)}`
          : characters.length
            ? 'Built from the chapters you extracted'
            : 'Extracted never'} ·
        spoiler-free unless you allow it. Corrections you make win over AI output.
      </p>
    </div>
  )
}
