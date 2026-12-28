import { useCallback, useEffect, useRef, useState } from 'react'
import * as api from '../api'
import { speakerForText } from '../lib/theatre'
import type { TTSSentence } from '../lib/tts'

/* Theatre mode client state: per-book voice casting + dialogue maps, the
 * voice resolver handed to useTTS, and the prefetch-ahead scheduler that
 * keeps the NEXT chapter's dialogue map ready while the current one plays
 * (extraction latency is hidden behind the chapter you are listening to).
 *
 * Degradation ladder — each step falls back to the narrator voice (null →
 * useTTS uses the reader's normal voice):
 *   theatre off · no AI configured · quota exhausted · book not indexed ·
 *   chapter without dialogue · quote that matches no TTS sentence. */

const DEAD_RETRY_MS = 5 * 60_000

/** THEATRE MODE IS PAUSED (user decision 2026-09-06): the dialogue-attribution
 *  quality and the interaction with the main TTS engine aren't where they
 *  need to be, so the whole feature is dormant — no UI, no resolver handed
 *  to useTTS, no background calls. The code stays for future development;
 *  flip this to false to bring theatre back. Normal TTS is untouched either
 *  way: with the resolver absent it runs the original single-voice path. */
export const THEATRE_PAUSED = true

export type TheatreStatus = 'off' | 'ready' | 'preparing' | 'unavailable'

export interface TheatreController {
  enabled: boolean
  status: TheatreStatus
  /** null = still checking; false = no AI configured (toggle grays out) */
  aiAvailable: boolean | null
  /** bumps on every voice-setup change (toggle, narrator, cast voices) —
   *  the reader flushes the TTS pipeline on it so a toggle-off plays the
   *  normal single voice IMMEDIATELY, no stale audio */
  revision: number
  /** call after any voice-map/narrator change made outside this hook */
  notifyVoicesChanged: () => void
  /** does the current chapter have a dialogue map with segments? (bar hint) */
  sectionHasDialogue: (section: number | null) => boolean
  /** display name of the speaker of the currently audible sentence (chip) */
  speaking: string | null
  toggle: () => void
  /** useTTS voice resolver — returns null to keep the normal narrator voice */
  resolveVoice: (sentenceIndex: number, sentence: TTSSentence, section: number) => string | null
  /** called when a sentence becomes audible; drives the chip + section track */
  markSentence: (sentence: TTSSentence | null, section: number | null) => void
}

export function useTheatre(
  bookId: string,
  currentSection: number | null,
  ensureBookIndex: (onProgress?: (done: number, total: number) => void) => Promise<void>,
  language: string | null = null,
): TheatreController {
  const [enabled, setEnabled] = useState(false)
  const [status, setStatus] = useState<TheatreStatus>('off')
  const [speaking, setSpeaking] = useState<string | null>(null)
  // theatre attribution runs on the shared AI config — without it the
  // feature can only narrate, so the toggle grays out instead of pretending
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null)
  const [revision, setRevision] = useState(0)

  const voicesRef = useRef<api.BookVoiceState | null>(null)
  const mapsRef = useRef<Map<number, api.DialogueSegment[]>>(new Map())
  const enabledRef = useRef(false)
  const sectionRef = useRef(currentSection)
  const inFlightRef = useRef<Set<number>>(new Set())
  const deadUntilRef = useRef(0)
  const sessionRef = useRef(0)
  // Edge voice catalogue + deterministic per-NAME voices: attribution must
  // work even where the cast hasn't been extracted yet (a spoken line whose
  // speaker is missing from the cast still gets its own stable voice)
  const edgeVoicesRef = useRef<api.TTSVoice[]>([])
  const nameVoiceCacheRef = useRef<Map<string, string>>(new Map())
  // TTS can run ahead of the reader's view (page-follow suppressed) — the
  // section the VOICE is in drives prefetch as well, so listened chapters
  // keep their dialogue maps
  const [ttsSection, setTtsSection] = useState<number | null>(null)

  useEffect(() => { enabledRef.current = enabled && !THEATRE_PAUSED }, [enabled])
  useEffect(() => { sectionRef.current = currentSection }, [currentSection])

  // per-book voice state (also the persisted on/off switch) — skipped while
  // theatre is paused: no requests, no state, nothing
  useEffect(() => {
    if (THEATRE_PAUSED) return
    const session = ++sessionRef.current
    voicesRef.current = null
    mapsRef.current = new Map()
    inFlightRef.current = new Set()
    setSpeaking(null)
    setStatus('off')
    setEnabled(false)
    setAiAvailable(null)
    let cancelled = false
    api.getAiConfig().then(cfg => {
      if (!cancelled && session === sessionRef.current) {
        setAiAvailable(!!(cfg.hasKey && cfg.baseUrl && cfg.model))
      }
    }).catch(() => {
      if (!cancelled && session === sessionRef.current) setAiAvailable(false)
    })
    api.getDialogueVoices(bookId).then(state => {
      if (cancelled || session !== sessionRef.current) return
      voicesRef.current = state
      setEnabled(state.theatreEnabled)
    }).catch(err => console.warn('theatre voices load failed', err))
    return () => { cancelled = true }
  }, [bookId])

  const refreshStatus = useCallback(() => {
    if (!enabledRef.current) { setStatus('off'); return }
    setStatus(deadUntilRef.current > Date.now() ? 'unavailable' : 'preparing')
  }, [])

  const fetchMap = useCallback(async (sectionIndex: number, readerSection: number) => {
    if (mapsRef.current.has(sectionIndex) || inFlightRef.current.has(sectionIndex)) return
    inFlightRef.current.add(sectionIndex)
    try {
      const state = await api.getDialogueMap(bookId, sectionIndex, readerSection)
      if (state.status === 'ready' || state.status === 'empty') {
        mapsRef.current.set(sectionIndex, state.segments)
        return
      }
      if (state.status === 'missing') {
        await api.extractDialogueSection(bookId, sectionIndex, readerSection, false)
        const fresh = await api.getDialogueMap(bookId, sectionIndex, readerSection)
        if (fresh.status === 'ready' || fresh.status === 'empty') {
          mapsRef.current.set(sectionIndex, fresh.segments)
        }
        return
      }
      if (state.status === 'needs-index') {
        await ensureBookIndex()
        const fresh = await api.getDialogueMap(bookId, sectionIndex, readerSection)
        if (fresh.status === 'ready' || fresh.status === 'empty') {
          mapsRef.current.set(sectionIndex, fresh.segments)
        } else if (fresh.status === 'missing') {
          await api.extractDialogueSection(bookId, sectionIndex, readerSection, false)
          const retry = await api.getDialogueMap(bookId, sectionIndex, readerSection)
          if (retry.status === 'ready' || retry.status === 'empty') {
            mapsRef.current.set(sectionIndex, retry.segments)
          }
        }
        return
      }
      if (state.status === 'no-config' || state.status === 'quota') {
        deadUntilRef.current = Date.now() + DEAD_RETRY_MS
        refreshStatus()
      }
    } catch (err) {
      console.warn('theatre map fetch failed', err)
    } finally {
      inFlightRef.current.delete(sectionIndex)
    }
  }, [bookId, ensureBookIndex, refreshStatus])

  // load the Edge voice catalogue lazily — only theatre users pay for it
  useEffect(() => {
    if (THEATRE_PAUSED || !enabled || edgeVoicesRef.current.length) return
    api.listTTSVoices().then(v => { edgeVoicesRef.current = v }).catch(() => {})
  }, [enabled])

  // prefetch-ahead: while theatre is on, keep the current chapter's map (and
  // the next one) ready so switching chapters never waits on the AI. Runs
  // from both the reader's position and the voice's position (they diverge
  // when page-follow is suppressed).
  useEffect(() => {
    if (THEATRE_PAUSED || !enabled || deadUntilRef.current > Date.now()) return
    const anchors = [...new Set([currentSection, ttsSection].filter((s): s is number => s != null))]
    if (!anchors.length) return
    void (async () => {
      const targets = [...new Set(anchors.flatMap(s => [s, s + 1]))]
      for (const target of targets) {
        if (!enabledRef.current || deadUntilRef.current > Date.now()) return
        await fetchMap(target, Math.max(...anchors))
      }
      if (enabledRef.current) setStatus('ready')
    })()
  }, [enabled, currentSection, ttsSection, fetchMap])

  // voice setup changed (here or from the cast panel): re-sync server state
  // and bump the revision so the reader flushes the TTS pipeline — the
  // off switch must drop pre-fetched audio instantly
  const notifyVoicesChanged = useCallback(() => {
    if (THEATRE_PAUSED) return
    api.getDialogueVoices(bookId).then(state => { voicesRef.current = state }).catch(() => {})
    setRevision(v => v + 1)
  }, [bookId])

  const toggle = useCallback(() => {
    if (THEATRE_PAUSED) return
    const next = !enabledRef.current
    setEnabled(next)
    enabledRef.current = next
    setStatus(next ? 'preparing' : 'off')
    deadUntilRef.current = 0
    setRevision(v => v + 1)
    void api.saveDialogueVoices(bookId, { theatreEnabled: next })
      .then(state => { voicesRef.current = state })
      .catch(err => console.warn('theatre toggle persist failed', err))
    if (next) {
      // first activation with a cast but no voices yet: cast them now so
      // dialogue is distinguishable immediately (server picks per-language
      // voices; user refines them in the cast panel later)
      const voices = voicesRef.current
      if (voices && Object.keys(voices.voices).length === 0) {
        void api.autoAssignDialogueVoices(bookId).then(state => {
          voicesRef.current = state
        }).catch(() => { /* no cast / no voices list — narrator-only playback */ })
      }
    }
  }, [bookId])

  const resolveVoice = useCallback((_sentenceIndex: number, sentence: TTSSentence, section: number): string | null => {
    if (THEATRE_PAUSED || !enabledRef.current) return null
    const state = voicesRef.current
    if (!state) return null
    const segments = mapsRef.current.get(section)
    if (!segments?.length) return null
    const speaker = speakerForText(sentence.text, segments)
    if (!speaker) return null
    if (speaker.speakerId) {
      const voice = state.voices[speaker.speakerId]?.voice
      if (voice) return voice
    }
    if (!speaker.speaker || /^narrator$/i.test(speaker.speaker)) return state.narratorVoice
    // unbound speaker (cast incomplete for this chapter): a stable
    // name-derived voice from the book's language — theatre still
    // distinguishes speakers without a full cast extraction
    const cached = nameVoiceCacheRef.current.get(speaker.speaker)
    if (cached) return cached
    const voices = edgeVoicesRef.current
    if (!voices.length) return state.narratorVoice
    const prefix = (language || 'en').split('-')[0]!.toLowerCase()
    const pool = voices.filter(v =>
      v.locale.toLowerCase().startsWith(prefix) && !/(Ana|Libby|Maisie)Neural$/.test(v.id))
      .sort((a, b) => a.id.localeCompare(b.id))
    if (!pool.length) return state.narratorVoice
    let hash = 0
    for (const ch of speaker.speaker) hash = (hash * 31 + ch.charCodeAt(0)) | 0
    const voice = pool[Math.abs(hash) % pool.length]!.id
    nameVoiceCacheRef.current.set(speaker.speaker, voice)
    return voice
  }, [language])

  const markSentence = useCallback((sentence: TTSSentence | null, section: number | null) => {
    if (THEATRE_PAUSED) return
    if (section != null) {
      sectionRef.current = section
      setTtsSection(prev => (prev === section ? prev : section))
    }
    if (!sentence || !enabledRef.current) {
      setSpeaking(null)
      return
    }
    const segments = mapsRef.current.get(sectionRef.current ?? -1)
    const speaker = segments?.length ? speakerForText(sentence.text, segments) : null
    setSpeaking(speaker?.speakerId ? speaker.speaker : null)
  }, [])

  const sectionHasDialogue = useCallback((section: number | null) =>
    !THEATRE_PAUSED && section != null && (mapsRef.current.get(section)?.length ?? 0) > 0, [])

  return { enabled, status, aiAvailable, revision, notifyVoicesChanged, speaking, toggle, resolveVoice, markSentence, sectionHasDialogue }
}
