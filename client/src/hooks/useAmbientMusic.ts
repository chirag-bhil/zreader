import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMusicStream, searchMusic, type MusicTrack } from '../api'
import type { Mood } from '../lib/mood'

// procedural fallback pad: a soft chord drone so the atmosphere never dead-
// ends when the music API is unreachable. Each mood maps to a base chord.
const PADS: Record<Mood, number[]> = {
  calm: [110, 164.81, 220],          // A2 E3 A3 — warm open fifth + octave
  tense: [73.42, 77.78, 110],        // D2 D#2 A2 — low dissonant cluster
  sad: [87.31, 130.81, 174.61],      // F2 C3 F3 — minor-ish open
  joyful: [130.81, 164.81, 196],     // C3 E3 G3 — major triad
  romantic: [98, 146.83, 196],       // G2 D3 G3 — warm
  dark: [65.41, 69.3, 98],           // C2 C#2 G2 — dark cluster
  energetic: [146.83, 185, 220],     // D3 F#3 A3 — brighter
  neutral: [110, 164.81, 220],       // same as calm
}

export interface AmbientMusicStatus {
  playing: boolean
  trackTitle: string | null
  source: 'online' | 'pad' | null
}

interface Live {
  kind: 'online' | 'pad'
  title: string | null
  gain: GainNode
  base: number // loudness normalization factor (online) or fixed pad level
  stop: () => void
}

// loudness normalization target (~ -20 dBFS); tracks are normalized so a
// quiet piano piece and a bright track play at the same perceived level
const RMS_TARGET = 0.1

function computeRms(buffer: AudioBuffer): number {
  const n = buffer.length
  const ch = buffer.numberOfChannels
  const step = 4
  let sum = 0
  let count = 0
  for (let c = 0; c < ch; c++) {
    const d = buffer.getChannelData(c)
    for (let i = 0; i < n; i += step) {
      const s = d[i]!
      sum += s * s
      count++
    }
  }
  return count ? Math.sqrt(sum / count) : 0
}

// mood intensity scales the music down for faint moods and up for strong
// ones — a tense 0.3 chapter should not sound like a tense 0.9 one
const moodFactor = (intensity: number) => 0.5 + 0.5 * Math.min(1, Math.max(0, intensity))

// cancel any pending automation and hold the CURRENT value as the new ramp
// anchor. Reading .value while a ramp is scheduled returns the stale value
// the ramp started from — fading from it makes the level jump/click.
// cancelAndHoldAtTime does this natively (Safari 14.1+/Chrome); the manual
// setValueAtTime path covers the rest.
function holdAndRamp(param: AudioParam, ctx: AudioContext, target: number, rampSec: number): void {
  const t = ctx.currentTime
  const hold = param as AudioParam & { cancelAndHoldAtTime?: (time: number) => void }
  if (typeof hold.cancelAndHoldAtTime === 'function') {
    hold.cancelAndHoldAtTime(t)
  } else {
    param.cancelScheduledValues(t)
    param.setValueAtTime(param.value, t)
  }
  param.linearRampToValueAtTime(target, t + rampSec)
}

// background music that follows the chapter mood: online CC track when the
// music API answers, procedural pad otherwise; the outgoing track is faded
// while the incoming one ramps in (true overlap crossfade)
export function useAmbientMusic(
  enabled: boolean,
  mood: Mood | null,
  volume: number,
  duckLevel = 1,
  intensity = 0.5,
  onStatus?: (status: AmbientMusicStatus) => void,
): AmbientMusicStatus & { skip: () => void } {
  const [status, setStatus] = useState<AmbientMusicStatus>({ playing: false, trackTitle: null, source: null })

  const ctxRef = useRef<AudioContext | null>(null)
  const masterRef = useRef<GainNode | null>(null)
  const duckGainRef = useRef<GainNode | null>(null)
  const liveRef = useRef<Live | null>(null)
  const moodRef = useRef<Mood | null>(null)
  const enabledRef = useRef(enabled)
  const volumeRef = useRef(volume)
  const duckLevelRef = useRef(duckLevel)
  const intensityRef = useRef(intensity)
  const pickIdxRef = useRef(0)
  // aborts the in-flight track download when the mood changes mid-download
  // or the hook unmounts — otherwise a finished download for a stale mood
  // still decodes (expensive on Android) before the stale check runs
  const downloadAbortRef = useRef<AbortController | null>(null)
  const onStatusRef = useRef(onStatus)
  useEffect(() => { onStatusRef.current = onStatus })
  useEffect(() => { enabledRef.current = enabled }, [enabled])
  useEffect(() => { volumeRef.current = volume }, [volume])
  useEffect(() => { duckLevelRef.current = duckLevel }, [duckLevel])
  useEffect(() => { intensityRef.current = intensity }, [intensity])

  const emit = useCallback((s: AmbientMusicStatus) => {
    setStatus(s)
    onStatusRef.current?.(s)
  }, [])

  const getCtx = useCallback((): AudioContext | null => {
    if (typeof AudioContext === 'undefined') return null
    if (!ctxRef.current) {
      ctxRef.current = new AudioContext()
      // keep the reported status truthful — a suspended context is silent,
      // so the UI must not claim music is playing; when the context comes
      // back (user gesture, Android resume) this flips the status back
      ctxRef.current.onstatechange = () => {
        const ctx = ctxRef.current
        const live = liveRef.current
        if (!ctx || !live || !enabledRef.current || !moodRef.current) return
        emit({
          playing: ctx.state === 'running',
          trackTitle: live.title,
          source: live.kind,
        })
      }
      masterRef.current = ctxRef.current.createGain()
      // duck bus: the reader voice (TTS) lowers this while speaking — fast
      // attack, slow release (asymmetric like every audio engine's ducking)
      duckGainRef.current = ctxRef.current.createGain()
      duckGainRef.current.gain.value = duckLevelRef.current
      masterRef.current.connect(duckGainRef.current)
      duckGainRef.current.connect(ctxRef.current.destination)
    }
    return ctxRef.current
  }, [emit])

  // Android/iOS suspend the AudioContext while backgrounded; on return it
  // stays suspended and the music silently never comes back — resume on
  // visibility returns and bfcache restores
  useEffect(() => {
    const recover = () => {
      const ctx = ctxRef.current
      if (!ctx || document.hidden || !enabledRef.current || !moodRef.current) return
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    }
    window.addEventListener('visibilitychange', recover)
    window.addEventListener('pageshow', recover)
    return () => {
      window.removeEventListener('visibilitychange', recover)
      window.removeEventListener('pageshow', recover)
    }
  }, [])

  // browsers start AudioContext suspended; it may only resume inside a user
  // gesture — hook the first pointer/key interaction while music is enabled
  const unlockedRef = useRef(false)
  const tryUnlock = useCallback(() => {
    const ctx = ctxRef.current
    if (!ctx || unlockedRef.current) return
    if (ctx.state === 'suspended') {
      void ctx.resume().then(() => {
        if (ctx.state === 'running') unlockedRef.current = true
      }).catch(() => {})
    } else {
      unlockedRef.current = true
    }
  }, [])
  useEffect(() => {
    if (!enabled) return
    const unlock = () => tryUnlock()
    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)
    tryUnlock()
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [enabled, tryUnlock])

  // TTS ducking: voice down the music quickly, restore it slowly
  useEffect(() => {
    const ctx = ctxRef.current
    const g = duckGainRef.current?.gain
    if (!ctx || !g || ctx.state === 'closed') return
    const t = ctx.currentTime
    try {
      g.cancelScheduledValues(t)
      g.setTargetAtTime(duckLevel, t, duckLevel < 1 ? 0.08 : 0.35)
    } catch { /* closed mid-flight */ }
  }, [duckLevel])

  // fade out + stop the outgoing audio after it ramps down (0.6s)
  const fadeOut = useCallback((live: Live | null) => {
    if (!live) return
    const ctx = ctxRef.current
    if (ctx) holdAndRamp(live.gain.gain, ctx, 0, 0.6)
    window.setTimeout(() => live.stop(), 650)
  }, [])

  const startPad = useCallback((mood: Mood): Live | null => {
    const ctx = getCtx()
    if (!ctx || !masterRef.current) return null
    try {
      const freqs = PADS[mood]
      const gain = ctx.createGain()
      gain.gain.setValueAtTime(0, ctx.currentTime)
      gain.gain.linearRampToValueAtTime(
        0.14 * volumeRef.current * moodFactor(intensityRef.current),
        ctx.currentTime + 2,
      )
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = 520
      filter.Q.value = 0.6
      const oscs: OscillatorNode[] = []
      freqs.forEach((f, i) => {
        const osc = ctx.createOscillator()
        osc.type = 'sine'
        osc.frequency.value = f
        osc.detune.value = i === 0 ? -4 : 4
        const g = ctx.createGain()
        g.gain.value = 1 / (i + 1)
        osc.connect(g).connect(filter)
        osc.start()
        oscs.push(osc)
      })
      filter.connect(gain).connect(masterRef.current)
      return {
        kind: 'pad' as const,
        title: null,
        gain,
        base: 0.14,
        stop: () => {
          const t = ctx.currentTime
          try {
            const hold = gain.gain as AudioParam & { cancelAndHoldAtTime?: (time: number) => void }
            if (typeof hold.cancelAndHoldAtTime === 'function') hold.cancelAndHoldAtTime(t)
            else {
              gain.gain.cancelScheduledValues(t)
              gain.gain.setValueAtTime(gain.gain.value, t)
            }
            gain.gain.linearRampToValueAtTime(0, t + 0.4)
          } catch { /* closed */ }
          window.setTimeout(() => oscs.forEach(o => { try { o.stop() } catch { /* done */ } }), 450)
        },
      }
    } catch (err) {
      console.warn('pad build failed', err)
      return null
    }
  }, [getCtx])

  const startOnline = useCallback(async (mood: Mood): Promise<Live | null> => {
    const ctx = ctxRef.current
    if (!ctx || !masterRef.current) return null
    let tracks: MusicTrack[] = []
    try {
      const res = await searchMusic(mood)
      tracks = res.tracks
    } catch {
      tracks = []
    }
    const track = tracks.length ? tracks[pickIdxRef.current % tracks.length]! : null
    if (track) pickIdxRef.current += 1
    if (!track) return null
    // a previous download (mood changed / skip while loading) is now junk —
    // kill it so the network and decode work stop too
    downloadAbortRef.current?.abort()
    const abort = new AbortController()
    downloadAbortRef.current = abort
    let buffer: AudioBuffer | null = null
    try {
      const res = await fetchMusicStream(track, abort.signal)
      if (!res.ok) throw new Error(`stream ${res.status}`)
      const bytes = await res.arrayBuffer()
      if (abort.signal.aborted) return null
      buffer = await ctx.decodeAudioData(bytes)
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return null
      console.warn('music stream failed', err)
      return null
    }
    if (abort.signal.aborted || !enabledRef.current || moodRef.current !== mood) return null
    // loudness normalization: every track is brought to the same RMS level
    // (capped ±12 dB so extreme outliers can't blast), so switching moods
    // never jumps the volume
    const rms = computeRms(buffer)
    const norm = rms > 0.0001 ? Math.min(4, Math.max(0.25, RMS_TARGET / rms)) : 1
    try {
      const gain = ctx.createGain()
      gain.gain.setValueAtTime(0, ctx.currentTime)
      gain.gain.linearRampToValueAtTime(
        Math.min(1, volumeRef.current * norm * moodFactor(intensityRef.current)),
        ctx.currentTime + 2,
      )
      const src = ctx.createBufferSource()
      src.buffer = buffer
      src.loop = true
      src.connect(gain).connect(masterRef.current)
      src.start()
      return {
        kind: 'online' as const,
        title: `${track.title} — ${track.artist}`,
        gain,
        base: norm,
        stop: () => {
          try {
            src.stop()
          } catch { /* done */ }
          src.disconnect()
          gain.disconnect()
        },
      }
    } catch (err) {
      console.warn('track build failed', err)
      return null
    }
  }, [])

  // transition to a mood's sound: instant procedural pad; upgrade to the
  // online CC track when it lands (shared by mood changes and track skips)
  const ensureMood = useCallback((m: Mood) => {
    const ctx = getCtx()
    if (!ctx) return
    if (ctx.state === 'suspended') void ctx.resume()
    const previous = liveRef.current
    const pad = startPad(m)
    liveRef.current = pad
    fadeOut(previous)
    // a suspended context is silent — only claim "playing" when audio is
    // actually running; the statechange handler flips it on resume
    emit({
      playing: ctx.state === 'running',
      trackTitle: null,
      source: 'pad',
    })
    void startOnline(m).then(live => {
      if (!live) return
      if (liveRef.current !== pad) {
        // mood changed again while downloading
        live.stop()
        return
      }
      liveRef.current = live
      fadeOut(pad)
      emit({
        playing: ctxRef.current?.state === 'running',
        trackTitle: live.title,
        source: live.kind,
      })
    })
  }, [startPad, startOnline, fadeOut, getCtx, emit])

  useEffect(() => {
    if (!enabled || !mood) {
      downloadAbortRef.current?.abort()
      if (liveRef.current) {
        fadeOut(liveRef.current)
        liveRef.current = null
      }
      moodRef.current = null
      if (status.playing) emit({ playing: false, trackTitle: null, source: null })
      return
    }
    if (moodRef.current === mood && liveRef.current) return
    moodRef.current = mood
    ensureMood(mood)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, mood])

  // skip the current track: advance the rotation and transition to the next
  // pick for the same mood
  const skip = useCallback(() => {
    const m = moodRef.current
    if (!m || !enabledRef.current) return
    pickIdxRef.current += 1
    ensureMood(m)
  }, [ensureMood])

  useEffect(() => {
    // always apply — the ref-sync effect above would defeat a change guard
    const ctx = ctxRef.current
    if (!ctx || ctx.state === 'closed') return
    if (liveRef.current) {
      try {
        liveRef.current.gain.gain.cancelScheduledValues(ctx.currentTime)
        liveRef.current.gain.gain.setTargetAtTime(
          Math.max(0, Math.min(1,
            liveRef.current.base * volumeRef.current * moodFactor(intensityRef.current))),
          ctx.currentTime, 0.2,
        )
      } catch { /* closed mid-flight */ }
    }
  }, [volume, intensity])

  useEffect(() => () => {
    enabledRef.current = false
    moodRef.current = null
    downloadAbortRef.current?.abort()
    liveRef.current?.stop()
    liveRef.current = null
    if (ctxRef.current) {
      void ctxRef.current.close().catch(() => {})
      ctxRef.current = null
      masterRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { playing: status.playing, trackTitle: status.trackTitle, source: status.source, skip }
}
