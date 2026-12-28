import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { finished } from 'node:stream/promises'
import { get as httpsGet } from 'node:https'
import path from 'node:path'
import { Router } from 'express'
import { Agent as UndiciAgent, fetch as undiciFetch } from 'undici'
import { safeFetch } from './ssrf.ts'

// ccMixter sends a huge response header block (giant cookies) that overflows
// node's default 16KB header caps (both node:http and the global fetch
// dispatcher) — give it a dedicated undici agent with a bigger limit
const ccAgent = new UndiciAgent({ maxHeaderSize: 131_072 })

// ambient background music, properly categorized by mood:
// 1. ccMixter (keyless API, CC-licensed BGM with user tags — dark ambient,
//    calm piano, etc.) — precise mood matching
// 2. Internet Archive netlabels (free CC music) as fallback
// 3. client-side procedural pad as last resort
// Tracks are downloaded once into data/music-cache and streamed through this
// proxy so the app's CSP stays tight; search results cached in memory.

const UA = 'zreader/0.1 (self-hosted book reader; contact: local)'

// ccMixter tag queries per mood (their search matches user tags; no OR
// syntax, so each mood runs two plain-tag queries that are merged)
const MOOD_QUERIES: Record<string, [string, string]> = {
  calm: ['calm ambient', 'soft piano'],
  tense: ['dark ambient', 'suspense'],
  sad: ['sad', 'melancholic'],
  joyful: ['happy', 'upbeat'],
  romantic: ['romantic', 'dreamy'],
  dark: ['dark', 'ominous'],
  energetic: ['energetic', 'driving'],
  neutral: ['ambient', 'cinematic'],
}

const trackCache = new Map<string, { at: number; tracks: Track[] }>()
const CACHE_TTL = 60 * 60 * 1000

// node's global fetch (undici) is flaky against some hosts (ccMixter); the
// https module is reliable — use it for the search APIs
function fetchText(url: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, { headers: { 'User-Agent': UA } }, res => {
      const chunks: Buffer[] = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`http-${res.statusCode}`))
        } else {
          resolve(Buffer.concat(chunks).toString('utf8'))
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
  })
}

let cacheDir = path.resolve('data', 'music-cache')
const activeDownloads = new Map<string, Promise<void>>()

// the music cache would otherwise grow forever (every played track is a
// full mp3 on disk) — keep it under a cap by evicting the oldest files
const MUSIC_CACHE_CAP = 300 * 1024 * 1024
let lastEvictAt = 0
function evictMusicCache() {
  const now = Date.now()
  if (now - lastEvictAt < 60_000) return
  lastEvictAt = now
  try {
    const entries: { name: string; mtimeMs: number; size: number }[] = []
    let total = 0
    for (const name of readdirSync(cacheDir)) {
      if (!name.endsWith('.mp3')) continue
      const st = statSync(path.join(cacheDir, name))
      entries.push({ name, mtimeMs: st.mtimeMs, size: st.size })
      total += st.size
    }
    if (total <= MUSIC_CACHE_CAP) return
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const e of entries) {
      if (total <= MUSIC_CACHE_CAP) break
      rmSync(path.join(cacheDir, e.name), { force: true })
      total -= e.size
    }
  } catch (err) {
    console.warn('music cache eviction failed', err instanceof Error ? err.message : err)
  }
}

export interface Track {
  id: string
  title: string
  artist: string
  license: string
  file: string // full remote URL (ccMixter or archive.org)
  durationSec?: number
  bitrateKbps?: number
  instrumental?: boolean
}

// tracks with human voice clash with the TTS reading — skip anything tagged
// with vocal markers. Two tiers: name/tags are decisive (substring match,
// uploaders tag their vocals), the description is only trusted on whole-word
// hits (descriptions like "a song for a rainy day" are not vocal evidence).
const VOCAL_MARKERS = [
  'vocal', 'vocals', 'voice', 'singing', 'sing', 'singer', 'songs', 'song',
  'lyrics', 'spoken', 'speech', 'talk', 'rap', 'rapping', 'choir', 'chant',
  'humming', 'a cappella', 'acapella', 'karaoke', 'opera', 'shout', 'singalong',
  'feat', 'featuring', 'vocalist', 'chorus',
]

// whole-word markers for the description tier ('sing' would false-positive
// inside ordinary words, so only the unambiguous ones apply there)
const VOCAL_WORD_MARKERS = [
  'vocals', 'vocal', 'lyrics', 'singing', 'singer', 'vocalist', 'spoken',
  'speech', 'rapping', 'choir', 'chanting', 'humming', 'a cappella',
  'acapella', 'karaoke', 'opera', 'singalong', 'featuring', 'feat.',
]

const hasVocal = (...texts: (string | undefined)[]): boolean => {
  const [name, tags, usertags, description] = texts
  const strong = `${name ?? ''} ${tags ?? ''} ${usertags ?? ''}`.toLowerCase()
  if (VOCAL_MARKERS.some(m => strong.includes(m))) return true
  // 'instrumental' on the tags overrides any weak description hits
  if (/instrumental|no vocals|no-vocals|without vocals/.test(strong)) return false
  const weak = (description ?? '').toLowerCase()
  return VOCAL_WORD_MARKERS.some(m =>
    new RegExp(`\\b${m.replace(/\./g, '\\.')}\\b`).test(weak))
}

const isInstrumental = (...texts: (string | undefined)[]): boolean =>
  texts.some(t => /instrumental|no vocals|no-vocals|without vocals/i.test(t ?? ''))

// audio-quality gates: too-short clips loop annoyingly and low bitrates
// sound muddy behind the text; unknown fields pass (metadata is unreliable)
const MIN_DURATION_SEC = 90
const MIN_BITRATE_KBPS = 96

const parseLengthSec = (raw: string | undefined): number => {
  if (!raw) return 0
  if (raw.includes(':')) {
    return raw.split(':').map(Number).reduce((acc, part) => acc * 60 + (part || 0), 0)
  }
  return Number(raw) || 0
}

// instrumental tracks first, then longer ones, then higher bitrates — the
// client rotates from the top so picks stay quality-sorted
const rankTracks = (tracks: Track[]): Track[] =>
  tracks.sort((a, b) =>
    Number(!!b.instrumental) - Number(!!a.instrumental)
    || (b.durationSec ?? 0) - (a.durationSec ?? 0)
    || (b.bitrateKbps ?? 0) - (a.bitrateKbps ?? 0))

// ccMixter: keyless JSON API, direct MP3 download URLs, CC licenses
async function searchCcMixter(mood: string): Promise<Track[]> {
  const tags = MOOD_QUERIES[mood] ?? MOOD_QUERIES.neutral
  const tracks: Track[] = []
  const seen = new Set<string>()
  for (const tag of tags) {
    const url = `https://ccmixter.org/api/query?limit=6&tags=${encodeURIComponent(tag)}&f=json`
    let text = ''
    let ok = false
    // ccMixter is flaky (transient SQL errors / network drops) — retry twice
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        const res = await undiciFetch(url, {
          dispatcher: ccAgent,
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(20_000),
        })
        if (!res.ok) throw new Error(`http-${res.status}`)
        text = await res.text()
        ok = true
      } catch (err) {
        if (attempt === 2) {
          const cause = (err as { cause?: { code?: string } }).cause
          console.warn('ccmixter tag query failed', tag,
            err instanceof Error ? err.message : err, '| code:', cause?.code ?? '')
        }
      }
    }
    if (!ok) continue
    let data: Array<{
      upload_name?: string
      user_name?: string
      license_name?: string
      upload_tags?: string
      upload_description_plain?: string
      upload_extra?: { usertags?: string }
      files?: Array<{
        download_url?: string
        file_filesize?: string
        file_format_info?: { 'media-type'?: string }
      }>
    }>
    try {
      data = JSON.parse(text)
    } catch {
      continue
    }
    for (const item of data) {
      // skip anything with a human voice — it would fight the TTS narration
      if (hasVocal(item.upload_name, item.upload_tags, item.upload_extra?.usertags, item.upload_description_plain)) {
        continue
      }
      const file = (item.files ?? []).find(f => {
        const size = Number((f.file_filesize ?? '').match(/\d+(\.\d+)?/)?.[0] ?? 0)
        return f.download_url && f.file_format_info?.['media-type'] === 'audio'
          && size > 0.2 && size < 8
      })
      if (!file?.download_url) continue
      const id = `ccm-${item.upload_name ?? item.user_name ?? Math.random()}`
      if (seen.has(id)) continue
      seen.add(id)
      tracks.push({
        id,
        title: item.upload_name ?? 'Untitled',
        artist: item.user_name ?? 'Unknown',
        license: item.license_name ?? 'CC',
        file: file.download_url,
        instrumental: isInstrumental(item.upload_tags, item.upload_extra?.usertags),
      })
      if (tracks.length >= 8) return rankTracks(tracks)
    }
  }
  return rankTracks(tracks)
}

// archive.org netlabels fallback — same vocal filtering and quality gates as
// ccMixter: unfiltered results regularly include vocal/song tracks, which
// clash badly with the TTS narration
async function searchArchive(mood: string): Promise<Track[]> {
  const tags = MOOD_QUERIES[mood] ?? MOOD_QUERIES.neutral
  const q = encodeURIComponent(
    `(${tags.join(' OR ')}) AND mediatype:audio AND format:mp3 AND collection:netlabels`,
  )
  const url = `https://archive.org/advancedsearch.php?q=${q}&fl%5B%5D=identifier&fl%5B%5D=title&rows=10&output=json`
  let text: string
  try {
    text = await fetchText(url, 15_000)
  } catch (err) {
    throw new Error(`archive search failed: ${err instanceof Error ? err.message : err}`)
  }
  const data = JSON.parse(text) as { response?: { docs?: { identifier: string; title: string }[] } }
  const docs = data.response?.docs ?? []
  const tracks: Track[] = []
  for (const doc of docs.slice(0, 10)) {
    if (tracks.length >= 6) break
    try {
      const metaText = await fetchText(
        `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`,
        10_000,
      )
      const m = JSON.parse(metaText) as {
        files?: { name: string; size?: string; length?: string; bitrate?: string }[]
        metadata?: { title?: string; subject?: string | string[]; description?: string | string[] }
      }
      const subject = Array.isArray(m.metadata?.subject)
        ? m.metadata?.subject.join(' ')
        : m.metadata?.subject
      const description = Array.isArray(m.metadata?.description)
        ? m.metadata?.description.join(' ')
        : m.metadata?.description
      const title = m.metadata?.title || doc.title || doc.identifier
      if (hasVocal(title, subject, undefined, description)) continue
      // pick the best-quality mp3 the item offers (highest bitrate that
      // passes the gates); netlabel items often ship 64kbps + 128kbps + vbr
      const mp3s = (m.files ?? [])
        .filter(f => /\.mp3$/i.test(f.name) && !/source/i.test(f.name))
        .map(f => ({
          name: f.name,
          size: Number(f.size ?? 0),
          durationSec: parseLengthSec(f.length),
          bitrateKbps: Math.round(Number(f.bitrate ?? 0)),
        }))
        .filter(f => f.size > 200_000 && f.size < 12_000_000
          && (f.durationSec === 0 || f.durationSec >= MIN_DURATION_SEC)
          && (f.bitrateKbps === 0 || f.bitrateKbps >= MIN_BITRATE_KBPS))
        .sort((a, b) => b.bitrateKbps - a.bitrateKbps)
      const file = mp3s[0]
      if (!file) continue
      tracks.push({
        id: doc.identifier,
        title,
        artist: 'netlabel',
        license: 'CC',
        file: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}`,
        durationSec: file.durationSec || undefined,
        bitrateKbps: file.bitrateKbps || undefined,
        instrumental: isInstrumental(subject, description),
      })
    } catch {
      // skip items that fail metadata lookup
    }
  }
  return rankTracks(tracks)
}

export function musicRouter(dataDir: string) {
  const router = Router()
  cacheDir = path.join(dataDir, 'music-cache')
  mkdirSync(cacheDir, { recursive: true })

  router.get('/music/search', async (req, res) => {
    const mood = String(req.query.mood ?? '').trim().toLowerCase()
    if (!mood) return res.status(400).json({ error: 'mood required' })
    const hit = trackCache.get(mood)
    if (hit && Date.now() - hit.at < CACHE_TTL) {
      return res.json({ tracks: hit.tracks })
    }
    let tracks: Track[] = []
    try {
      tracks = await searchCcMixter(mood)
    } catch (err) {
      console.warn('ccmixter search failed, trying archive.org', err instanceof Error ? err.message : err)
    }
    if (!tracks.length) {
      try {
        tracks = await searchArchive(mood)
      } catch (err) {
        console.warn('archive.org search failed', err instanceof Error ? err.message : err)
      }
    }
    // an empty result is usually a transient provider failure — don't pin
    // "no music" for a full hour; retry on the next search
    if (tracks.length) trackCache.set(mood, { at: Date.now(), tracks })
    res.json({ tracks })
  })

  // the stream endpoint only ever serves tracks this server's search
  // returned — restrict it to the two providers instead of proxying any
  // public HTTPS URL
  const STREAM_HOSTS = ['ccmixter.org', 'archive.org']
  const isAllowedStreamHost = (host: string): boolean =>
    STREAM_HOSTS.includes(host) || STREAM_HOSTS.some(h => host.endsWith(`.${h}`))

  router.get('/music/stream', async (req, res) => {
    let url: URL
    try {
      url = new URL(String(req.query.url ?? ''))
    } catch {
      return res.status(400).json({ error: 'bad url' })
    }
    if (url.protocol !== 'https:' || !isAllowedStreamHost(url.hostname)) {
      return res.status(400).json({ error: 'bad url' })
    }

    const key = createHash('sha1').update(url.href).digest('hex')
    const cachePath = path.join(cacheDir, `${key}.mp3`)

    const sendFile = () => {
      res.setHeader('Content-Type', 'audio/mpeg')
      const stream = createReadStream(cachePath)
      stream.on('error', () => {
        if (!res.headersSent) res.status(502).json({ error: 'cache-read-failed' })
        else res.end()
      })
      stream.pipe(res)
    }

    if (existsSync(cachePath)) {
      sendFile()
      return
    }

    const existing = activeDownloads.get(cachePath)
    if (existing) {
      try {
        await existing
        sendFile()
      } catch (err) {
        if (!res.headersSent) res.status(502).json({ error: 'stream-failed' })
        else res.end()
      }
      return
    }

    const tempPath = `${cachePath}.${process.pid}.${Date.now()}.part`
    const download = (async (): Promise<void> => {
      // ccMixter hotlink-protects its files — a Referer from their own site
      // is required, otherwise it answers 403
      const headers: Record<string, string> = { 'User-Agent': UA }
      if (url.hostname === 'ccmixter.org' || url.hostname.endsWith('.ccmixter.org')) {
        headers.Referer = 'https://ccmixter.org/'
      }
      // the plain global fetch uses undici's 16KB header cap — ccMixter's
      // giant cookies overflow it, so the stream MUST use the dedicated
      // oversized-header agent (search already does; the stream missed it)
      const upstream = await safeFetch(url, {
        headers,
        signal: AbortSignal.timeout(120_000),
        dispatcher: ccAgent,
      })
      if (!upstream.ok) throw new Error(`upstream ${upstream.status}`)
      const body = upstream.body
      if (!body) throw new Error('empty upstream')
      if (!res.destroyed) res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'audio/mpeg')
      const fileStream = createWriteStream(tempPath, { flags: 'wx' })
      try {
        for await (const chunk of body) {
          const buf = Buffer.from(chunk)
          if (!fileStream.write(buf)) {
            await new Promise<void>(resolve => fileStream.once('drain', resolve))
          }
          if (!res.destroyed) res.write(buf)
        }
        fileStream.end()
        await finished(fileStream)
        renameSync(tempPath, cachePath)
        if (!res.destroyed) res.end()
        evictMusicCache()
      } catch (err) {
        fileStream.destroy()
        rmSync(tempPath, { force: true })
        throw err
      }
    })()
    activeDownloads.set(cachePath, download)
    try {
      await download
    } catch (err) {
      const message = err instanceof Error ? err.message : 'stream failed'
      console.warn('music stream failed', message)
      if (!res.headersSent) res.status(502).json({ error: 'stream-failed' })
      else res.end()
    } finally {
      if (activeDownloads.get(cachePath) === download) activeDownloads.delete(cachePath)
    }
  })

  return router
}
