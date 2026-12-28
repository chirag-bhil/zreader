import { useCallback, useEffect, useRef, useState } from 'react'
import { Overlayer } from 'foliate-js/overlayer.js'
import { buildBlocks, buildWordRanges, emphaticGapFactor, findSentenceAtPage, findSentenceAtPoint, findSentenceByText, OrderedChunkQueue, retrySynthesis, ttsGapSec, ttsPlaybackGap, type TTSBlock, type TTSSentence, type TTSWord } from '../lib/tts'
import { isCfiInLocation } from '../lib/cfi'
import type { FolViewElement } from '../lib/foliate'
import * as api from '../api'

const TICKS_PER_SEC = 10_000_000
const KEY_WORD = 'tts-word'
const FALLBACK_HIGHLIGHT = '#c9a14d'
// default "breathing" pauses (Readest parity: 0.15s between sentences,
// 0.3s between paragraphs; both rate-scaled by the ttsGapSec power law
// and overridable via the TTS bar sliders). Edge bakes ~1s of dead air
// per utterance — trim it and insert our own controlled gaps.
const SENTENCE_GAP_SEC = 0.15
const PARAGRAPH_GAP_SEC = 0.3
const SCHEDULE_SAFETY_SEC = 0.05
// how long a playing session with an empty queue and nothing synthesizing may
// sit silent before the watchdog re-speaks the current sentence — an OS audio
// interruption or a dead pipeline must not end listening. Audible audio
// counts as progress (see the tick watchdog below), so this can stay short
// without restarting long sentences on a loop.
const STALL_WATCHDOG_MS = 10_000
// upper bound on the intentional silence between two sentences (max slider
// values 0.6 + 0.8 at the slowest rate, doubled on emphatic ends) — the
// stall watchdog must not mistake a long breathing pause at the tail of a
// chunk for a dead pipeline
const MAX_GAP_SEC = 6
// how many sentences the pipeline may synthesize at once. One worker keeps
// the queue filled against ~0.3-0.5s per synthesized sentence; the second
// worker absorbs a slow request (a retry, a rotation handshake) without the
// queue draining — the server pool has two connection slots for exactly this
const PIPELINE_WORKERS = 2

export interface TTSVoice {
  id: string
  locale: string
  gender: string
  name: string
}

export interface TTSController {
  active: boolean
  paused: boolean
  rate: number
  voice: string
  voices: TTSVoice[]
  text: string
  backVisible: boolean
  error: string | null
  sentenceGap: number
  paragraphGap: number
  setRate: (rate: number) => void
  setVoice: (voice: string) => void
  setSentenceGap: (sec: number) => void
  setParagraphGap: (sec: number) => void
  start: () => void
  startFromRange: (sectionIndex: number, range: Range) => void
  startFromChapter: (index: number) => void
  stop: () => void
  togglePause: () => void
  prevSentence: () => void
  nextSentence: () => void
  backToLocation: () => void
  /** drop every cached/scheduled sentence and re-speak the current one in
   *  the CURRENT voice setup — the theatre-mode off switch relies on this
   *  to guarantee normal single-voice playback the moment it turns off */
  flush: () => void
}

function getOverlayer(view: FolViewElement | null, index: number): Overlayer | undefined {
  const item = view?.renderer?.getContents().find(c => c.index === index && c.overlayer)
  return item?.overlayer as Overlayer | undefined
}

function clearOverlay(view: FolViewElement | null, index: number | null, key: string) {
  if (index == null || !view) return
  getOverlayer(view, index)?.remove(key)
}

function addOverlay(view: FolViewElement | null, index: number | null, key: string, range: Range, color: string) {
  clearOverlay(view, index, key)
  if (index == null || !view) return
  getOverlayer(view, index)?.add(key, range, Overlayer.highlight, { color })
}

// theme-aware highlight: read the --tts-highlight variable injected into the
// content doc (set from the active theme's accent in buildReaderCSS)
function themeHighlightColor(doc: Document): string {
  try {
    const v = doc.documentElement
      ? getComputedStyle(doc.documentElement).getPropertyValue('--tts-highlight').trim()
      : ''
    return v || FALLBACK_HIGHLIGHT
  } catch {
    return FALLBACK_HIGHLIGHT
  }
}

interface SynthResult {
  blob: Blob
  boundaries: { offset: number; duration: number; text: string }[]
}

const synthFetch = async (rawText: string, voice: string, lang: string, rate: number): Promise<SynthResult> => {
  // a sentence that spans hard source line wraps carries '\n's — Edge TTS
  // treats them as prosody breaks and inserts a mid-sentence pause, so send
  // one blank line. Word boundaries are per-word, so highlight mapping is
  // unaffected.
  const text = rawText.replace(/\s+/g, ' ').trim()
  const res = await retrySynthesis(
    () => api.synthesizeTTS(text, voice, lang, rate, AbortSignal.timeout(35_000)),
  )
  // decode the base64 payload directly — fetching a data: URL would be
  // blocked by the app CSP (connect-src 'self') and is slower anyway
  const bin = atob(res.audio)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const blob = new Blob([bytes], { type: res.mime })
  return { blob, boundaries: res.boundaries }
}

interface DecodedChunk {
  buffer: AudioBuffer
  boundaries: { offset: number; duration: number; text: string }[]
  trimStart: number
  trimEnd: number
  duration: number // trimmed duration
}

interface ScheduledChunk {
  index: number
  source: AudioBufferSourceNode
  startTime: number
  duration: number
  trimStart: number
  boundaries: { offset: number; duration: number; text: string }[]
  ended: boolean
}

// cut the silence Edge bakes around every utterance (Readest pcm.ts port):
// per-sample amplitude detection (~-46 dBFS — decoder dither is quieter),
// small pads for a natural attack/release, and NO all-or-nothing minimum
// length, so short sentences ("Yes.", "8.") no longer play ~1s of dead air
const SILENCE_THRESHOLD = 0.005
const HEAD_PAD_SEC = 0.02
const TAIL_PAD_SEC = 0.05
const EDGE_FADE_SEC = 0.003

function findSpeechBounds(samples: Float32Array, sampleRate: number): { startSec: number; endSec: number } {
  if (samples.length === 0 || sampleRate <= 0) return { startSec: 0, endSec: 0 }
  let first = -1
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) > SILENCE_THRESHOLD) {
      first = i
      break
    }
  }
  if (first === -1) {
    // all silence: play as-is rather than scheduling a zero-length chunk
    return { startSec: 0, endSec: samples.length / sampleRate }
  }
  let last = first
  for (let i = samples.length - 1; i >= first; i--) {
    if (Math.abs(samples[i]!) > SILENCE_THRESHOLD) {
      last = i
      break
    }
  }
  return {
    startSec: Math.max(0, first / sampleRate - HEAD_PAD_SEC),
    endSec: Math.min(samples.length / sampleRate, (last + 1) / sampleRate + TAIL_PAD_SEC),
  }
}

// copy the detected speech span into a fresh mono buffer and fade its edges —
// speech cuts land on non-zero samples, and an unfaded step clicks against
// the inter-sentence gap
function makeTrimmedBuffer(ctx: AudioContext, buffer: AudioBuffer): {
  buffer: AudioBuffer
  trimStart: number
  trimEnd: number
  duration: number
} {
  const channel = buffer.getChannelData(0)
  const sr = buffer.sampleRate
  const { startSec, endSec } = findSpeechBounds(channel, sr)
  const startSample = Math.floor(startSec * sr)
  const endSample = Math.min(channel.length, Math.ceil(endSec * sr))
  const len = Math.max(endSample - startSample, 1)
  const out = ctx.createBuffer(1, len, sr)
  const outData = out.getChannelData(0)
  outData.set(channel.subarray(startSample, endSample))
  const n = Math.min(Math.floor(EDGE_FADE_SEC * sr), Math.floor(len / 2))
  for (let i = 0; i < n; i++) {
    const gain = i / n
    outData[i]! *= gain
    outData[len - 1 - i]! *= gain
  }
  return { buffer: out, trimStart: startSec, trimEnd: buffer.duration - endSec, duration: len / sr }
}

export function useTTS(
  view: FolViewElement | null,
  getSectionIndex: () => number | null,
  language: string | undefined,
  rate: number,
  onRateChange: (rate: number) => void,
  voice: string,
  onVoiceChange: (voice: string) => void,
  sentenceGap: number,
  paragraphGap: number,
  onSentenceGapChange: (sec: number) => void,
  onParagraphGapChange: (sec: number) => void,
  locationCfi: string | null,
  getVisibleRange: () => Range | null,
  onWord?: (word: TTSWord | null, sentence: TTSSentence | null,
    pos: { sentence: number; total: number } | null) => void,
  onSentence?: (sentence: TTSSentence, section: number,
    pos: { sentence: number; total: number }) => void,
  // theatre mode (per-sentence character voices): resolve the voice for one
  // sentence BEFORE synthesis. Returning null keeps the normal narrator
  // voice — without this param the engine behaves exactly as before.
  getVoiceForSentence?: (sentenceIndex: number, sentence: TTSSentence,
    section: number) => string | null,
): TTSController {
  const [active, setActive] = useState(false)
  const [paused, setPaused] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [voices, setVoices] = useState<TTSVoice[]>([])
  const [backVisible, setBackVisible] = useState(false)

  const runningRef = useRef(false)
  const pausedRef = useRef(false)
  const followRef = useRef(true)
  const rateRef = useRef(rate)
  const voiceRef = useRef(voice)
  const langRef = useRef(language ?? 'en')
  const rateMountedRef = useRef(false)
  const sentenceGapRef = useRef(sentenceGap || SENTENCE_GAP_SEC)
  const paragraphGapRef = useRef(paragraphGap || PARAGRAPH_GAP_SEC)
  const blocksRef = useRef<TTSBlock[]>([])
  const sentencesRef = useRef<TTSSentence[]>([])
  const wordsRef = useRef<{ text: string; range: Range }[]>([])
  const wordColorRef = useRef(FALLBACK_HIGHLIGHT)
  const indexRef = useRef(0)
  const sectionRef = useRef<number | null>(null)
  const viewRef = useRef(view)
  const onWordRef = useRef(onWord)
  useEffect(() => { onWordRef.current = onWord })
  const onSentenceRef = useRef(onSentence)
  useEffect(() => { onSentenceRef.current = onSentence })
  const voiceResolverRef = useRef(getVoiceForSentence)
  useEffect(() => { voiceResolverRef.current = getVoiceForSentence })
  const getIndexRef = useRef(getSectionIndex)
  const getVisibleRangeRef = useRef(getVisibleRange)
  const ttsCfiRef = useRef<string | null>(null)
  // saved reading position — the fallback anchor for "read aloud" when the
  // visible page range hasn't arrived yet (or belongs to a previous section)
  const locationCfiRef = useRef<string | null>(locationCfi)
  useEffect(() => { locationCfiRef.current = locationCfi }, [locationCfi])
  const sectionChangedAtRef = useRef(0)
  const lastScrollAtRef = useRef(0)
  const pendingScrollRef = useRef(false)
  const cacheRef = useRef<Map<number, SynthResult>>(new Map())
  const wordIndexRef = useRef(-1)
  // which chunk the word-boundary scan last ran against — the tick resumes
  // the scan from the previous index instead of re-walking from 0
  const lastScanChunkRef = useRef(-1)
  const rafRef = useRef(0)
  // watchdog: the pause button is the only thing that may stop the voice —
  // any silent stall (OS audio interruption on Android, a hung pipeline,
  // a suspended context) must self-heal. Touched on every schedule, chunk
  // end and synthesis start; the rAF tick checks it.
  const lastProgressAtRef = useRef(Date.now())
  // section transitions have a legit quiet window (loading + rendering the
  // next chapter can take seconds) — the watchdog must stand down during it
  // or it restarts the last paragraph of the previous section on a loop
  const transitionUntilRef = useRef(0)

  // ---- Web Audio gapless session ----
  const ctxRef = useRef<AudioContext | null>(null)
  const scheduledRef = useRef<ScheduledChunk[]>([])
  const nextStartTimeRef = useRef(0)
  const activeIndexRef = useRef(-1)
  // synthesis requests currently in flight, keyed by sentence index — two
  // pipeline workers fetch in parallel, so a slow request (a retry, a
  // connection rotation) no longer serializes the whole refill
  const preparingRef = useRef<Map<number, Promise<DecodedChunk>>>(new Map())
  // completed chunks wait here until every earlier sentence is ready — the
  // two workers finish out of order, but audio must be scheduled in reading
  // order (otherwise the voice jumps ahead a paragraph and back)
  const orderRef = useRef(new OrderedChunkQueue<DecodedChunk>())
  // Readest-style detached pipeline: prepare/schedule chunks as fast as
  // synthesis allows (bounded by pending depth), so the audio clock queues
  // them back-to-back and synthesis latency never becomes an audible gap
  const nextToPrepareRef = useRef(0)
  const pipeAliveRef = useRef(false)
  const consecutiveFailuresRef = useRef(0)
  const speakSentenceRef = useRef<(i: number) => void>(() => {})
  const activateRef = useRef<(sc: ScheduledChunk) => void>(() => {})
  const failStopRef = useRef<(msg: string) => void>(() => {})
  const kickRef = useRef<() => void>(() => {})

  // NOTE: never auto-resume a suspended context here — a background preload
  // (prepareChunk) would un-pause a user-paused session. Resume only in
  // explicit user-gesture paths (start / startFromRange / togglePause).
  const getCtx = useCallback((): AudioContext | null => {
    if (typeof AudioContext === 'undefined') return null
    if (!ctxRef.current) ctxRef.current = new AudioContext()
    return ctxRef.current
  }, [])

  // every abort invalidates all in-flight async continuations (synthesis
  // promises resolving after a jump/restart would otherwise schedule the
  // wrong sentence — the classic "reads the same text again" race)
  const sessionRef = useRef(0)

  const abortSession = useCallback(() => {
    for (const sc of scheduledRef.current) {
      sc.source.onended = null
      try { sc.source.stop() } catch { /* not started or already ended */ }
      try { sc.source.disconnect() } catch { /* ignore */ }
    }
    scheduledRef.current = []
    // a still-in-flight synthesis belongs to the dead session — dropping the
    // slots here is what lets the next speakSentence re-fetch sentence i
    // instead of awaiting the orphaned promise forever (the orphan's own
    // result is discarded by the session guard when it settles)
    preparingRef.current.clear()
    orderRef.current.reset(0)
    nextStartTimeRef.current = 0
    activeIndexRef.current = -1
    sessionRef.current++
    pipeAliveRef.current = false
    // invalidate any tick still executing: without the bump it would reschedule
    // itself and clobber the id of whatever loop starts next
    tickGenRef.current++
    cancelAnimationFrame(rafRef.current)
    tickAliveRef.current = false
    clearOverlay(viewRef.current, sectionRef.current, KEY_WORD)
  }, [])

  // the rAF loop is what paints word highlights and follows the page — every
  // restart path (jump to paragraph, chapter advance, rate/voice change)
  // aborts the session and must bring the loop back, or speech continues
  // with no highlight (tickAliveRef guards against double loops)
  const tickAliveRef = useRef(false)
  const tickRef = useRef<() => void>(() => {})
  /* A tick that is already executing when the session is aborted goes on to
     reschedule itself and overwrites rafRef with a fresh id — orphaning the
     loop ensureTick() just started, whose id is then unrecoverable. That
     survivor reschedules forever: abortSession and the unmount cleanup can
     only cancel one id, so it burns CPU and touches page state after unmount.
     A generation counter makes every superseded tick stop instead. */
  const tickGenRef = useRef(0)
  const startTick = useCallback(() => {
    tickGenRef.current++
    tickAliveRef.current = true
    rafRef.current = requestAnimationFrame(() => tickRef.current())
  }, [])
  const ensureTick = useCallback(() => {
    if (tickAliveRef.current) return
    startTick()
  }, [startTick])

  // browsers may start the AudioContext suspended (autoplay policy) — a
  // session started outside a gesture would stay silent forever, freezing
  // word progression (RSVP). Unlock on the first interaction while active.
  const unlockedRef = useRef(false)
  useEffect(() => {
    if (!active) return
    const ctx = ctxRef.current
    if (ctx?.state === 'running') {
      unlockedRef.current = true
      return
    }
    const unlock = () => {
      const c = ctxRef.current
      if (!c) return
      void c.resume().then(() => {
        if (c.state === 'running') unlockedRef.current = true
      }).catch(() => {})
    }
    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [active])

  useEffect(() => () => {
    runningRef.current = false
    abortSession()
    clearOverlay(viewRef.current, sectionRef.current, KEY_WORD)
    if (ctxRef.current) {
      void ctxRef.current.close().catch(() => {})
      ctxRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- pause plumbing: suspend()/resume() are async and resolve in whatever
  // order they finish — rapid toggles (or a jump racing a toggle) used to
  // resolve out of order and leave the context opposite the paused UI. The
  // paused refs flip synchronously (strict alternating semantics); only the
  // async context ops are serialized through this chain, in call order.
  // Declared before tick/kick so every consumer closes over it directly.
  const pauseOpRef = useRef<Promise<void>>(Promise.resolve())
  const resumeAudio = useCallback(() => {
    pauseOpRef.current = pauseOpRef.current.then(async () => {
      const ctx = ctxRef.current
      if (ctx && ctx.state !== 'running') {
        try { await ctx.resume() } catch (err) { console.warn('TTS resume failed', err) }
      }
    })
  }, [])
  const suspendAudio = useCallback(() => {
    pauseOpRef.current = pauseOpRef.current.then(async () => {
      const ctx = ctxRef.current
      if (ctx && ctx.state === 'running') {
        try { await ctx.suspend() } catch (err) { console.warn('TTS suspend failed', err) }
      }
    })
  }, [])

  const prepareChunk = useCallback(async (i: number): Promise<DecodedChunk | null> => {
    const inFlight = preparingRef.current.get(i)
    if (inFlight) return inFlight
    const sentences = sentencesRef.current
    if (i >= sentences.length) return null
    lastProgressAtRef.current = Date.now()
    const promise = (async () => {
      const voice = voiceResolverRef.current?.(i, sentences[i]!, sectionRef.current ?? 0) ?? voiceRef.current
      // keep the synthesized audio for the session so a re-spoken sentence
      // (rate/voice change, paragraph jump back) doesn't refetch over the
      // network — but only in the plain single-voice path: the theatre-mode
      // resolver may answer a different voice for the same sentence later
      const plain = voiceResolverRef.current == null
      const cached = plain ? cacheRef.current.get(i) : undefined
      const result = await (cached ?? synthFetch(sentences[i]!.text, voice, langRef.current, rateRef.current))
      if (plain) {
        if (cacheRef.current.size > 300) cacheRef.current.clear()
        cacheRef.current.set(i, result)
      }
      const ctx = getCtx()
      if (!ctx) throw new Error('no audio context')
      const buffer = await ctx.decodeAudioData(await result.blob.arrayBuffer())
      const trimmed = makeTrimmedBuffer(ctx, buffer)
      return { buffer: trimmed.buffer, boundaries: result.boundaries, trimStart: trimmed.trimStart, trimEnd: trimmed.trimEnd, duration: trimmed.duration }
    })()
    preparingRef.current.set(i, promise)
    try {
      return await promise
    } finally {
      if (preparingRef.current.get(i) === promise) preparingRef.current.delete(i)
    }
  }, [getCtx])

  // does sentence index i end its paragraph block? (block-end sentences get
  // the extra paragraph pause on top of the sentence pause — Readest's
  // sentence gap + controller paragraph gap model)
  const endsBlock = useCallback((i: number): boolean => {
    let acc = 0
    for (const b of blocksRef.current) {
      acc += b.sentences.length
      if (i < acc) return i === acc - 1
    }
    return true
  }, [])

  const scheduleChunk = useCallback((i: number, chunk: DecodedChunk) => {
    const ctx = ctxRef.current
    if (!ctx) return
    // idempotent: the pipeline and the onended fallback overlap by design —
    // the same sentence must never be scheduled twice
    if (scheduledRef.current.some(c => c.index === i && !c.ended)) return
    const start = Math.max(nextStartTimeRef.current, ctx.currentTime + SCHEDULE_SAFETY_SEC)
    const source = ctx.createBufferSource()
    source.buffer = chunk.buffer
    source.connect(ctx.destination)
    source.start(start)
    const sc: ScheduledChunk = {
      index: i,
      source,
      startTime: start,
      duration: chunk.duration,
      trimStart: chunk.trimStart,
      boundaries: chunk.boundaries,
      ended: false,
    }
    scheduledRef.current.push(sc)
    // Readest-parity pause after this sentence (exact): the STORED gaps are
    // divided by the rate at playback (BufferedTTSClient `#sentenceGapSec /
    // rate`, TTSController `#paragraphGapSec / ttsRate`), the paragraph gap
    // stacks on the sentence gap at block ends, and an emphatic end
    // (question/exclamation/ellipsis — Readest gap.ts #6412) doubles the
    // sentence pause so the narrator can let it land
    const sentenceGap = ttsPlaybackGap(sentenceGapRef.current, rateRef.current)
      * emphaticGapFactor(sentencesRef.current[i]?.text ?? '')
    const gap = endsBlock(i)
      ? sentenceGap + ttsPlaybackGap(paragraphGapRef.current, rateRef.current)
      : sentenceGap
    nextStartTimeRef.current = start + chunk.duration + gap
    lastProgressAtRef.current = Date.now()
    source.onended = () => {
      sc.ended = true
      scheduledRef.current = scheduledRef.current.filter(c => !c.ended)
      lastProgressAtRef.current = Date.now()
      /* The "next unspoken" pointer must not depend on requestAnimationFrame:
         rAF is suspended while the tab is hidden, which is exactly when
         lock-screen listening happens. Advancing here — the sentence really
         has been spoken — keeps progress moving with no rAF at all. Without
         it the pointer stayed on the first sentence, the section-end check
         re-spoke sentence 1, and the chapter looped forever. */
      if (indexRef.current <= sc.index) indexRef.current = sc.index + 1
      if (!runningRef.current) return
      if (!scheduledRef.current.length && preparingRef.current.size === 0
        && orderRef.current.pending === 0) {
        // everything spoken and nothing being fetched: the pipeline is done —
        // advance (section end, next section, or stop at end of book)
        void speakSentenceRef.current(indexRef.current)
      } else {
        // a slot freed: let the pipeline top up the queue
        kickRef.current()
      }
    }
    ensureTick()
    // the first scheduled chunk becomes active right away; later ones are
    // picked up by the rAF loop exactly when their start time arrives
    if (scheduledRef.current.length === 1) activateRef.current(sc)
  }, [endsBlock, ensureTick])

  // a chunk became audible: sync the UI/highlight state to its sentence
  const activateChunk = useCallback((sc: ScheduledChunk) => {
    activeIndexRef.current = sc.index
    // the "next unspoken" position advances when a sentence BECOMES AUDIBLE —
    // it must never run ahead of the voice or prev/next would skip lines
    indexRef.current = sc.index + 1
    const sentences = sentencesRef.current
    const entry = sentences[sc.index]
    if (entry) {
      setText(entry.text)
      wordColorRef.current = themeHighlightColor(entry.range.startContainer.ownerDocument!)
      wordsRef.current = buildWordRanges(entry)
      wordIndexRef.current = -1
      onWordRef.current?.(null, entry, { sentence: sc.index, total: sentences.length })
      onSentenceRef.current?.(entry, sectionRef.current ?? 0,
        { sentence: sc.index, total: sentences.length })
      const v = viewRef.current
      if (v) {
        try {
          ttsCfiRef.current = v.getCFI(sectionRef.current ?? 0, entry.range)
        } catch {
          /* range may be stale across reflows */
        }
      }
    }
  }, [])

  useEffect(() => { activateRef.current = activateChunk })

  useEffect(() => { viewRef.current = view }, [view])
  useEffect(() => { getIndexRef.current = getSectionIndex }, [getSectionIndex])
  useEffect(() => { getVisibleRangeRef.current = getVisibleRange }, [getVisibleRange])
  useEffect(() => { langRef.current = language ?? 'en' }, [language])

  // clear the pending-scroll latch on the next relocate so word-follow can
  // fire again against a fresh visible range (prevents scroll thrashing);
  // if the relocate brought a different section into view (back-to-TTS
  // jumps), force a word highlight re-add so it's visible again
  useEffect(() => {
    const v = viewRef.current
    if (!v) return
    const onRelocate = () => {
      pendingScrollRef.current = false
      if (followRef.current && runningRef.current) {
        const loc = v.currentLocation
        if (loc && loc.index !== sectionRef.current) wordIndexRef.current = -1
      }
    }
    v.addEventListener('relocate', onRelocate)
    return () => v.removeEventListener('relocate', onRelocate)
  }, [view])

  useEffect(() => {
    rateRef.current = rate
    // Readest parity (TTSPlayerSheet handleSelectRate): a rate change
    // rescales the STORED gap settings from the defaults via the 0.6 power
    // law — playback then divides them by rate again, so the effective
    // pause matches Readest exactly at every speed. Skipped on mount (the
    // stored settings are already what the user picked).
    if (rateMountedRef.current) {
      onSentenceGapChange(ttsGapSec(SENTENCE_GAP_SEC, rate))
      onParagraphGapChange(ttsGapSec(PARAGRAPH_GAP_SEC, rate))
    } else {
      rateMountedRef.current = true
    }
    if (active && !pausedRef.current) {
      cacheRef.current.clear()
      restartCurrent()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate])
  useEffect(() => {
    voiceRef.current = voice
    cacheRef.current.clear()
    if (active && !pausedRef.current) restartCurrent()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice])

  // pause changes only affect FUTURE scheduling (the gap after each chunk
  // is fixed when it is scheduled) — no restart needed, unlike rate/voice
  useEffect(() => { sentenceGapRef.current = sentenceGap || SENTENCE_GAP_SEC }, [sentenceGap])
  useEffect(() => { paragraphGapRef.current = paragraphGap || PARAGRAPH_GAP_SEC }, [paragraphGap])

  useEffect(() => {
    let cancelled = false
    api.listTTSVoices().then(list => {
      if (!cancelled) setVoices(list)
    }).catch(err => console.warn('Failed to load TTS voices', err))
    return () => { cancelled = true }
  }, [])

  // auto-pick a voice matching the book language when none is set — DEFERRED
  // while a session is active: flipping the voice mid-playback restarts the
  // sentence being spoken (the "same text reads twice" report — the voice
  // list often arrives while the first long sentence is still playing, so
  // that sentence's audio replays from the start). The match applies at the
  // next start instead.
  const pendingVoiceRef = useRef<string | null>(null)
  useEffect(() => {
    if (!voices.length) return
    if (voice && voices.some(v => v.id === voice)) {
      pendingVoiceRef.current = null
      return
    }
    const lang = langRef.current
    const prefix = (lang || 'en').split('-')[0].toLowerCase()
    const pick =
      voices.find(v => v.locale.toLowerCase() === lang.toLowerCase())
      ?? voices.find(v => v.locale.toLowerCase().startsWith(prefix))
      ?? voices.find(v => v.id === 'en-US-AriaNeural')
      ?? voices[0]
    if (!pick || pick.id === voice) return
    if (active) {
      pendingVoiceRef.current = pick.id
    } else {
      pendingVoiceRef.current = null
      onVoiceChange(pick.id)
    }
  }, [voices, voice, onVoiceChange, active])

  // the reference position for follow/back-to-TTS: the currently spoken WORD
  // (Readest's getCurrentHighlightCfi — a sentence spanning a page break
  // keeps its start behind once the view follows the voice, so comparing the
  // sentence start would wrongly raise the back pill mid-sentence), falling
  // back to the sentence start
  const getAnchorCfi = useCallback((): string | null => {
    const v = viewRef.current
    const word = wordsRef.current[wordIndexRef.current]
    if (v && word) {
      try {
        const cfi = v.getCFI(sectionRef.current ?? 0, word.range)
        if (cfi) return cfi
      } catch {
        /* range may be stale across reflows */
      }
    }
    return ttsCfiRef.current
  }, [])

  // auto-follow suppression: when the view drifts away from the TTS location
  // (e.g. the user scrolls/pages ahead), stop following and surface the
  // "back to TTS" affordance — mirrors Readest's useTTSControl.
  useEffect(() => {
    if (!active) return
    const anchor = getAnchorCfi()
    if (!anchor || !locationCfi) return
    if (Date.now() - sectionChangedAtRef.current < 2000) return
    const inLocation = isCfiInLocation(anchor, locationCfi)
    followRef.current = inLocation
    setBackVisible(!inLocation)
  }, [locationCfi, active, getAnchorCfi])

  const backToLocation = useCallback(() => {
    const v = viewRef.current
    const cfi = ttsCfiRef.current
    if (!v || !cfi) return
    sectionChangedAtRef.current = Date.now()
    followRef.current = true
    setBackVisible(false)
    // the jump unloads/reloads sections — force the rAF tick to re-add the
    // current word highlight once the target section is back in the DOM
    wordIndexRef.current = -1
    clearOverlay(v, sectionRef.current, KEY_WORD)
    void v.goTo(cfi)
  }, [])

  const loadSection = useCallback(async (index: number): Promise<Document | null> => {
    const v = viewRef.current
    if (!v) return null
    const existing = v.renderer?.getContents().find(c => c.index === index)
    if (existing?.doc) return existing.doc
    if (!v.book?.sections?.[index]) return null
    await v.goTo(index)
    const doc = await new Promise<Document | null>(resolve => {
      let done = false
      let poll: number | undefined
      // one exit path for every outcome: without it the 5s timeout resolved
      // while `done` stayed false, so `check` rescheduled itself at 20Hz for
      // the rest of the session (one permanent timer per damaged chapter)
      // and the `load` listener was never removed.
      const finish = (d: Document | null) => {
        if (done) return
        done = true
        if (poll !== undefined) window.clearTimeout(poll)
        viewRef.current?.removeEventListener('load', onLoad)
        resolve(d)
      }
      const check = () => {
        if (done) return
        const item = viewRef.current?.renderer?.getContents().find(c => c.index === index)
        if (item?.doc) finish(item.doc)
        else poll = window.setTimeout(check, 50)
      }
      const onLoad = (e: Event) => {
        const { doc: d, index: i } = (e as CustomEvent).detail as { doc?: Document; index: number }
        if (i === index && d) finish(d)
      }
      viewRef.current?.addEventListener('load', onLoad)
      check()
      window.setTimeout(() => finish(null), 5000)
    })
    return doc
  }, [])

  // stop the session cleanly with a visible error — silent endless skipping
  // through the book is what reads as "skipped/repeated words"
  const failStop = useCallback((msg: string) => {
    runningRef.current = false
    pausedRef.current = false
    followRef.current = true
    abortSession()
    cacheRef.current.clear()
    setActive(false)
    setPaused(false)
    setBackVisible(false)
    setText('')
    setError(msg)
  }, [abortSession])

  useEffect(() => { failStopRef.current = failStop })

  // hand every chunk that is now next in reading order to the audio clock.
  // Workers complete in any order; only this drain decides playback order, so
  // a fast later sentence can never overtake a slow earlier one.
  const drainOrdered = useCallback((session: number) => {
    for (const { index, chunk } of orderRef.current.take()) {
      if (!runningRef.current || sessionRef.current !== session) return
      scheduleChunk(index, chunk)
    }
  }, [scheduleChunk])

  // Readest-style detached scheduler: fetch+schedule chunks as fast as
  // synthesis allows, bounded by the number of pending (not-yet-ended)
  // chunks. The audio clock then queues them back-to-back, so the audible
  // gap between sentences is exactly SENTENCE_GAP_SEC — never synthesis
  // latency. Two workers fetch in parallel (the server pool has two
  // connection slots for exactly this), so one slow request — a synthesis
  // retry, a connection rotation — no longer drains the queue by itself.
  // Session-guarded on every await.
  const kickPipeline = useCallback(() => {
    if (!runningRef.current || pipeAliveRef.current) return
    const session = sessionRef.current
    pipeAliveRef.current = true
    let live = PIPELINE_WORKERS
    const worker = async () => {
      try {
        for (;;) {
          if (!runningRef.current || sessionRef.current !== session) return
          // backpressure: leave room in the queue (deeper while the page is
          // hidden — lock-screen listening has no rAF loop to refill it).
          // Five queued sentences absorb a full Edge handshake (~2s) without
          // audible silence; each buffer is only ~1MB of decoded PCM.
          const pending = scheduledRef.current.filter(c => !c.ended).length
            + preparingRef.current.size
            + orderRef.current.pending
          const hidden = typeof document !== 'undefined' && document.hidden
          if (pending >= (hidden ? 8 : 5)) {
            await new Promise(r => setTimeout(r, 120))
            continue
          }
          const ctx = ctxRef.current
          if (ctx && nextStartTimeRef.current - ctx.currentTime > 30) {
            await new Promise(r => setTimeout(r, 120))
            continue
          }
          const i = nextToPrepareRef.current
          const sentences = sentencesRef.current
          if (i >= sentences.length) return
          // claimed before the await so both workers always pick distinct
          // indexes
          nextToPrepareRef.current++
          let chunk: DecodedChunk | null
          try {
            chunk = await prepareChunk(i)
          } catch (err) {
            console.warn('TTS synthesis failed, skipping sentence', err)
            if (!runningRef.current || sessionRef.current !== session) return
            const nothingQueued = scheduledRef.current.filter(c => !c.ended).length === 0
            if (activeIndexRef.current < 0 && nothingQueued) {
              // nothing has played and nothing is queued: Edge is unreachable
              // right now — stop cleanly instead of silently skipping
              failStopRef.current('TTS unavailable — check the connection and try again')
              return
            }
            consecutiveFailuresRef.current++
            if (consecutiveFailuresRef.current >= 3) {
              failStopRef.current('TTS keeps failing — check the connection')
              return
            }
            // mark it skipped so the next sentence is not blocked behind it
            orderRef.current.fail(i)
            drainOrdered(session)
            continue // skip this sentence, keep the queue moving
          }
          if (!runningRef.current || sessionRef.current !== session || !chunk) return
          consecutiveFailuresRef.current = 0
          orderRef.current.push(i, chunk)
          drainOrdered(session)
        }
      } finally {
        // only release the slot when the LAST worker of THIS session stops —
        // a stale pipeline's finally must not release a newer one's slot
        live--
        if (live === 0 && sessionRef.current === session) pipeAliveRef.current = false
      }
    }
    for (let w = 0; w < PIPELINE_WORKERS; w++) void worker()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepareChunk, scheduleChunk, drainOrdered])

  useEffect(() => { kickRef.current = kickPipeline })

  // start the pipeline at sentence i — restart, jump, prev/next paragraph
  // and chapter changes all funnel here; reaching the section end advances
  // the chapter (handled by the onended fallback via indexRef)
  const speakSentence = useCallback((i: number) => {
    if (!runningRef.current) return
    const sentences = sentencesRef.current
    if (i >= sentences.length) {
      void advanceSection()
      return
    }
    // cold start (queue empty): show the sentence text right away — with
    // synthesis latency the first chunk can take seconds to become audible
    // and the bar must not sit blank meanwhile
    if (scheduledRef.current.length === 0 && preparingRef.current.size === 0) {
      const s = sentences[i]
      if (s) setText(s.text)
    }
    nextToPrepareRef.current = i
    orderRef.current.reset(i)
    kickPipeline()
    ensureTick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kickPipeline, ensureTick])

  const tick = useCallback(() => {
    const gen = tickGenRef.current
    const ctx = ctxRef.current
    // Android/iOS interrupt audio (calls, notifications, app switches) and
    // leave the context suspended forever — a session the user is actively
    // listening to comes back by itself (the paused state is respected)
    if (runningRef.current && !pausedRef.current && ctx && ctx.state !== 'running') {
      resumeAudio()
    }
    if (runningRef.current && ctx && ctx.state === 'running') {
      // watchdog: only an actually-silent session may trip this. A chunk whose
      // scheduled window (audio + breathing gap) covers "now" counts as alive
      // even if it hasn't ended, so speaking time and intentional pauses never
      // read as a stall — only a quiet queue with nothing in flight does.
      // Stands down during section transitions: loading the next chapter is a
      // legit quiet window, not a stall.
      const nowEarly = ctx.currentTime
      const audible = scheduledRef.current.some(c =>
        !c.ended && nowEarly >= c.startTime && nowEarly < c.startTime + c.duration + MAX_GAP_SEC)
      if (audible) lastProgressAtRef.current = Date.now()
      else if (!pausedRef.current && preparingRef.current.size === 0
        && Date.now() - lastProgressAtRef.current > STALL_WATCHDOG_MS
        && Date.now() > transitionUntilRef.current) {
        lastProgressAtRef.current = Date.now()
        console.warn('TTS watchdog: stalled session, restarting the current sentence')
        restartCurrentRef.current()
      }
      const now = ctx.currentTime
      let current: ScheduledChunk | null = null
      for (const sc of scheduledRef.current) {
        if (!sc.ended && sc.startTime <= now) current = sc
      }
      if (current && current.index !== activeIndexRef.current) {
        activateRef.current(current)
      }
      if (current) {
        const elapsedMedia = now - current.startTime + current.trimStart
        const elapsedTicks = elapsedMedia * TICKS_PER_SEC
        // word boundaries are time-ordered and time only moves forward within
        // a chunk — resume the scan from the last index instead of 0 (the old
        // full scan ran O(n) per frame on every word of long sentences)
        let wordIdx = -1
        const boundaries = current.boundaries
        const resumeFrom = current.index === lastScanChunkRef.current
          ? Math.max(0, wordIndexRef.current - 1)
          : 0
        lastScanChunkRef.current = current.index
        for (let b = resumeFrom; b < boundaries.length; b++) {
          if (boundaries[b]!.offset <= elapsedTicks) wordIdx = b
          else break
        }
        // when resuming mid-list, earlier words all passed by definition
        if (wordIdx === -1 && resumeFrom > 0) wordIdx = wordIndexRef.current
        if (wordIdx >= 0 && wordIdx < wordsRef.current.length && wordIdx !== wordIndexRef.current) {
          wordIndexRef.current = wordIdx
          const word = wordsRef.current[wordIdx]!
          onWordRef.current?.(word, sentencesRef.current[current.index] ?? null,
            { sentence: current.index, total: sentencesRef.current.length })
          addOverlay(viewRef.current, sectionRef.current, KEY_WORD, word.range, wordColorRef.current)
          // follow the spoken word: turn the page as soon as the word moves
          // off the visible range; latch on pendingScroll so a stale visible
          // range can't thrash
          if (followRef.current && !pendingScrollRef.current && Date.now() - lastScrollAtRef.current > 250) {
            const visible = getVisibleRangeRef.current()
            if (visible) {
              try {
                const ahead = word.range.compareBoundaryPoints(Range.END_TO_START, visible) > 0
                const behind = word.range.compareBoundaryPoints(Range.START_TO_END, visible) < 0
                if (ahead || behind) {
                  lastScrollAtRef.current = Date.now()
                  pendingScrollRef.current = true
                  void viewRef.current?.renderer?.scrollToAnchor?.(word.range)
                }
              } catch {
                /* ranges from different docs during a section change */
              }
            }
          }
        }
      }
    }
    // the loop was superseded (abortSession/startTick ran while this frame was
    // in flight) — stop instead of overwriting the current loop's rAF id
    if (tickGenRef.current !== gen) return
    // reschedule directly (NOT startTick): the generation must stay stable for
    // the life of the loop, and this id is the one abortSession tracks
    rafRef.current = requestAnimationFrame(tick)
    tickAliveRef.current = true
  }, [])

  useEffect(() => { tickRef.current = tick })

  const setBlocks = useCallback((doc: Document) => {
    blocksRef.current = buildBlocks(doc, langRef.current)
    sentencesRef.current = blocksRef.current.flatMap(b => b.sentences)
  }, [])

  useEffect(() => {
    speakSentenceRef.current = speakSentence
  })

  // first flat-sentence index of each paragraph block
  const blockStarts = useCallback((): number[] => {
    const starts: number[] = []
    let acc = 0
    for (const b of blocksRef.current) {
      starts.push(acc)
      acc += b.sentences.length
    }
    return starts
  }, [])

  const blockOf = useCallback((sentenceIdx: number): number => {
    const starts = blockStarts()
    let block = 0
    for (let b = 0; b < starts.length; b++) {
      if (starts[b]! <= sentenceIdx) block = b
      else break
    }
    return block
  }, [blockStarts])

  // a skip (paragraph/jump/section) while paused must also resume the
  // suspended AudioContext — otherwise the UI says "playing" but the
  // scheduled chunks never start and the session is silently silent
  const unpause = useCallback(() => {
    if (!pausedRef.current) return
    pausedRef.current = false
    setPaused(false)
    resumeAudio()
  }, [resumeAudio])

  const jumpToSentence = useCallback((i: number) => {
    if (!runningRef.current) return
    abortSession()
    indexRef.current = i
    unpause()
    void speakSentence(i)
  }, [abortSession, speakSentence, unpause])

  const stop = useCallback(() => {
    runningRef.current = false
    pausedRef.current = false
    followRef.current = true
    abortSession()
    cacheRef.current.clear()
    setActive(false)
    setPaused(false)
    setBackVisible(false)
    setText('')
    setError(null)
  }, [abortSession])

  const advanceSection = useCallback(async () => {
    const v = viewRef.current
    if (!v || !runningRef.current) return
    transitionUntilRef.current = Date.now() + 15_000
    const next = (sectionRef.current ?? 0) + 1
    const sections = (v.book?.sections ?? []) as unknown[]
    if (next >= sections.length) {
      stop()
      return
    }
    // the user drifted away (follow suppressed): reaching the section end
    // must stop, not yank the viewport to the next chapter start — the
    // "back to TTS" pill already told them where the voice is
    if (!followRef.current) {
      stop()
      return
    }
    abortSession()
    const session = sessionRef.current
    sectionRef.current = next
    sectionChangedAtRef.current = Date.now()
    const doc = await loadSection(next)
    if (!runningRef.current || sessionRef.current !== session) return
    if (!doc) {
      // the next chapter failed to load (slow render, damaged section) — say
      // so instead of sitting silent with the play icon spinning
      failStopRef.current('Could not load the next chapter — try again')
      return
    }
    cacheRef.current.clear()
    setBlocks(doc)
    indexRef.current = 0
    void speakSentence(0)
  }, [loadSection, setBlocks, speakSentence, stop, abortSession])

  const prevSection = useCallback(async () => {
    const v = viewRef.current
    if (!v || !runningRef.current) return
    transitionUntilRef.current = Date.now() + 15_000
    const prev = (sectionRef.current ?? 0) - 1
    if (prev < 0) {
      abortSession()
      indexRef.current = 0
      unpause()
      void speakSentence(0)
      return
    }
    abortSession()
    const session = sessionRef.current
    sectionRef.current = prev
    sectionChangedAtRef.current = Date.now()
    const doc = await loadSection(prev)
    if (!runningRef.current || sessionRef.current !== session) return
    if (!doc) {
      failStopRef.current('Could not load the previous chapter — try again')
      return
    }
    cacheRef.current.clear()
    setBlocks(doc)
    const starts = blockStarts()
    const lastBlockStart = starts[starts.length - 1] ?? 0
    indexRef.current = lastBlockStart
    unpause()
    void speakSentence(lastBlockStart)
  }, [loadSection, setBlocks, blockStarts, abortSession, speakSentence, unpause])

  // ONE start path for every read-aloud entry point — the header button, the
  // reader menu, the selection "read from here" action, paragraph mode and
  // the TTS bar's chapter list all end up here, so they share the same
  // engine, voice, rate and gap settings. `pick` decides the first sentence
  // from the freshly built sentence list.
  const beginAt = useCallback((
    sectionIndex: number,
    pick: (sentences: TTSSentence[], page: Range | null) => number,
  ) => {
    const v = viewRef.current
    if (!v || sectionIndex < 0) return
    // every start replaces a live session (the header button's toggle-off is
    // handled by start() before it gets here)
    if (runningRef.current) stop()
    // snapshot the page BEFORE loadSection can navigate/reflow the view
    const page = getVisibleRangeRef.current()?.cloneRange() ?? null
    const ctx = getCtx()
    if (ctx) void ctx.resume() // warm up inside the user gesture
    runningRef.current = true
    pausedRef.current = false
    followRef.current = true
    consecutiveFailuresRef.current = 0
    setBackVisible(false)
    setPaused(false)
    setError(null)
    setActive(true)
    startTick()
    const session = sessionRef.current
    void (async () => {
      const doc = await loadSection(sectionIndex)
      if (!doc || !runningRef.current || sessionRef.current !== session) return
      cacheRef.current.clear()
      sectionRef.current = sectionIndex
      setBlocks(doc)
      const sentences = sentencesRef.current
      // the captured page must belong to this section's document; when it
      // doesn't (the view moved between the gesture and the load) fall back
      // to the saved reading position instead of silently starting at the
      // chapter's first sentence
      let anchor = page && page.startContainer.ownerDocument === doc ? page : null
      if (!anchor && locationCfiRef.current) {
        try {
          const nav = v.resolveNavigation(locationCfiRef.current)
          if (nav?.index === sectionIndex && nav.anchor) anchor = nav.anchor(doc) ?? null
        } catch { /* CFI no longer resolves — start at the section top */ }
      }
      let idx = pick(sentences, anchor)
      if (idx < 0) idx = 0
      if (idx >= sentences.length) idx = Math.max(0, sentences.length - 1)
      indexRef.current = idx
      void speakSentence(idx)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getCtx, loadSection, setBlocks, speakSentence, startTick, stop])

  // header/menu button: start at the top of the page the reader is looking
  // at (not the chapter start), or stop when a session is already running
  const start = useCallback(() => {
    if (active) {
      stop()
      return
    }
    const index = getIndexRef.current()
    if (index == null) return
    beginAt(index, (sentences, page) => findSentenceAtPage(sentences, page))
  }, [active, beginAt, stop])

  // TTS bar chapter list / RSVP "from beginning": always the section's first
  // sentence (an explicit request for the chapter start)
  const startFromChapter = useCallback((index: number) => {
    beginAt(index, () => 0)
  }, [beginAt])

  // selection toolbar "read from here": begin at the sentence containing the
  // selection start, re-anchored by text when the captured range belongs to
  // a section document that was replaced between capture and play
  const startFromRange = useCallback((sectionIndex: number, range: Range) => {
    const selectedText = range.toString().replace(/\s+/g, ' ').trim()
    const node = range.startContainer
    const offset = range.startOffset
    beginAt(sectionIndex, (sentences) => {
      const byPoint = findSentenceAtPoint(sentences, node, offset)
      if (byPoint >= 0) return byPoint
      if (selectedText) {
        const byText = findSentenceByText(sentences, selectedText)
        if (byText >= 0) {
          console.warn('tts: sentence range miss, re-anchored by text')
          return byText
        }
      }
      return 0
    })
  }, [beginAt])

  const restartCurrent = useCallback(() => {
    if (!runningRef.current || pausedRef.current) return
    // re-speak the sentence that was actually audible (activeIndexRef) —
    // indexRef points at the NEXT unspoken one
    const cur = activeIndexRef.current >= 0 ? activeIndexRef.current : Math.max(0, indexRef.current - 1)
    abortSession()
    indexRef.current = cur
    void speakSentence(cur)
  }, [abortSession, speakSentence])

  // theatre-mode separation: any voice-setup change flushes the pipeline so
  // what plays NEXT is always produced by the CURRENT setup — with theatre
  // off that is exactly the normal single default voice, nothing else
  const flush = useCallback(() => {
    cacheRef.current.clear()
    restartCurrent()
  }, [restartCurrent])

  // the rAF watchdog lives above restartCurrent's definition — reach it
  // through the same late-binding ref pattern as speakSentenceRef
  const restartCurrentRef = useRef<() => void>(() => {})
  useEffect(() => { restartCurrentRef.current = restartCurrent })

  const togglePause = useCallback(() => {
    if (!active) return
    // strict alternation on the refs: a fast double-toggle always ends back
    // where it started, regardless of how the async context ops interleave
    if (pausedRef.current) {
      pausedRef.current = false
      setPaused(false)
      resumeAudio()
    } else {
      pausedRef.current = true
      setPaused(true)
      suspendAudio()
    }
  }, [active, resumeAudio, suspendAudio])

  // paragraph-level skip (Readest's block navigation): next = next paragraph
  // block; crossing the last block advances to the next chapter, and prev
  // before the first block jumps to the previous chapter's last paragraph.
  const nextSentence = useCallback(() => {
    if (!active) return
    const starts = blockStarts()
    const block = blockOf(Math.max(0, indexRef.current - 1))
    const nextStart = starts[block + 1]
    if (nextStart != null) jumpToSentence(nextStart)
    else void advanceSection()
  }, [active, blockStarts, blockOf, jumpToSentence, advanceSection])

  const prevSentence = useCallback(() => {
    if (!active) return
    const starts = blockStarts()
    const block = blockOf(Math.max(0, indexRef.current - 1))
    if (block > 0) {
      jumpToSentence(starts[block - 1]!)
    } else {
      void prevSection()
    }
  }, [active, blockStarts, blockOf, jumpToSentence, prevSection])

  return {
    active,
    paused,
    rate,
    voice,
    voices,
    text,
    backVisible,
    error,
    sentenceGap: sentenceGap || SENTENCE_GAP_SEC,
    paragraphGap: paragraphGap || PARAGRAPH_GAP_SEC,
    setRate: onRateChange,
    setVoice: onVoiceChange,
    setSentenceGap: onSentenceGapChange,
    setParagraphGap: onParagraphGapChange,
    start,
    startFromRange,
    startFromChapter,
    stop,
    togglePause,
    prevSentence,
    nextSentence,
    backToLocation,
    flush,
  }
}
