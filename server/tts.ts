import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import WebSocket from 'ws'
import { generateSecMsGec } from './drm.ts'

const EDGE_SPEECH_URL =
  'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
const EDGE_API_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const CHROMIUM_VERSION = '143.0.3650.75'
const CHROMIUM_MAJOR = CHROMIUM_VERSION.split('.')[0]
const VOICES_URL =
  'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=' +
  EDGE_API_TOKEN
// per-attempt idle timeout — Edge either starts streaming or it doesn't;
// 30s of dead air made a failing connection cost a full skipped sentence
const WS_TIMEOUT_MS = 15_000
const RETRY_DELAY_MS = 400
const POOL_MAX_PER_KEY = 2
const CONN_IDLE_MS = 120_000
// utterances one pooled socket may serve before it is retired — past ~20
// back-to-back utterances Edge starts slowing its answers (measured), and a
// slowed socket is exactly what turns into audible breaks mid-chapter
const MAX_UTTERANCES_PER_CONN = 12
// start warming the replacement this many utterances before the cap, so the
// ~1.5s handshake is paid while the sibling connection still serves
const WARM_AHEAD_UTTERANCES = 4

const generateMuid = (): string => randomBytes(16).toString('hex').toUpperCase()

export interface TTSWordBoundary {
  offset: number
  duration: number
  text: string
}

export interface TTSVoice {
  id: string
  locale: string
  gender: string
  name: string
}

const FALLBACK_VOICES: TTSVoice[] = [
  ['en-US', 'Female', 'Aria'], ['en-US', 'Male', 'Guy'], ['en-US', 'Female', 'Jenny'],
  ['en-US', 'Male', 'Andrew'], ['en-US', 'Female', 'Emma'], ['en-GB', 'Female', 'Sonia'],
  ['en-GB', 'Male', 'Ryan'], ['en-AU', 'Female', 'Natasha'], ['en-IN', 'Female', 'Neerja'],
  ['en-CA', 'Female', 'Clara'], ['hi-IN', 'Female', 'Swara'], ['hi-IN', 'Male', 'Madhur'],
  ['zh-CN', 'Female', 'Xiaoxiao'], ['zh-CN', 'Male', 'Yunxi'], ['fr-FR', 'Female', 'Denise'],
  ['de-DE', 'Female', 'Katja'], ['es-ES', 'Female', 'Elvira'], ['ja-JP', 'Female', 'Nanami'],
  ['ko-KR', 'Female', 'SunHi'], ['pt-BR', 'Female', 'Francisca'], ['ru-RU', 'Female', 'Svetlana'],
  ['it-IT', 'Female', 'Elsa'], ['ar-SA', 'Female', 'Zariyah'],
].map(([locale, gender, base]) => ({
  id: `${locale}-${base}Neural`,
  locale,
  gender,
  name: `${base} (${locale})`,
}))

let voicesCache: { at: number; voices: TTSVoice[]; negative?: boolean } | null = null

export async function getTTSVoices(force = false): Promise<TTSVoice[]> {
  if (!force && voicesCache) {
    // a negative cache (failed fetch) expires in 60s so Edge is re-tried
    // soon; a real list lives for 6 hours
    const ttl = voicesCache.negative ? 60_000 : 6 * 60 * 60 * 1000
    if (Date.now() - voicesCache.at < ttl) return voicesCache.voices
  }
  try {
    const res = await fetch(VOICES_URL, { signal: AbortSignal.timeout(10_000) })
    if (res.ok) {
      const list = await res.json() as {
        ShortName?: string
        Locale?: string
        Gender?: string
        FriendlyName?: string
      }[]
      const voices = list
        .filter(v => v.ShortName && v.Locale && v.ShortName.includes('Neural'))
        .map(v => {
          const friendly = v.FriendlyName ?? v.ShortName!
          const name = friendly.replace(/\s*Online\s*(\(Natural\))?/i, '').replace(/^Microsoft\s*/i, '')
          return {
            id: v.ShortName!,
            locale: v.Locale!,
            gender: v.Gender ?? '',
            name: `${name} (${v.Locale})`,
          }
        })
      if (voices.length) {
        voicesCache = { at: Date.now(), voices }
        return voices
      }
    }
  } catch (err) {
    console.warn('Edge TTS voices fetch failed, using fallback list', err)
  }
  // a failed fetch must not poison the 6-hour cache — a single network blip
  // at startup would otherwise hide the real voice list for hours. Cache
  // the fallback only briefly so the next request re-tries Edge.
  if (!voicesCache) voicesCache = { at: Date.now(), voices: FALLBACK_VOICES, negative: true }
  return voicesCache.voices
}

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export const rateToSSML = (ratePct: number): string => {
  if (ratePct === 100) return '1'
  return ratePct > 100 ? `+${ratePct - 100}%` : `-${100 - ratePct}%`
}

const parseMetadata = (body: string): TTSWordBoundary[] => {
  try {
    const parsed = JSON.parse(body) as { Metadata?: {
      Type?: string
      Data?: { Offset?: number; Duration?: number; text?: { Text?: string } }
    }[] }
    const out: TTSWordBoundary[] = []
    for (const entry of parsed.Metadata ?? []) {
      if (entry.Type !== 'WordBoundary') continue
      const offset = entry.Data?.Offset
      const text = entry.Data?.text?.Text
      if (typeof offset !== 'number' || typeof text !== 'string' || !text) continue
      out.push({ offset, duration: entry.Data?.Duration ?? 0, text })
    }
    return out
  } catch {
    return []
  }
}

interface SynthResult {
  audio: Buffer
  boundaries: TTSWordBoundary[]
}

/* ---------- pooled Edge WebSocket connections ----------
 * One handshake (TLS + WS + Sec-MS-GEC) currently costs ~1.5-2s and Edge
 * accepts many utterances per connection, so per-sentence reconnect made
 * every sentence feel like it "starts late". Connections are pooled per
 * voice|lang|rate, marked idle after each turn.end and dropped on error;
 * the pool is capped so a flood of utterances can't stack sockets.
 *
 * Measured against the real provider (burst probe, one key): Edge
 * rate-shapes a connection driven back-to-back — isolated utterances answer
 * in ~0.3s, ~1.0-1.3s after ~20 rapid utterances on the same socket, and
 * 2-8s late in a long session. The reader hears that as breaks between
 * sentences, because the client pipeline cannot out-synthesize playback
 * anymore. Readest never sees this: it opens a FRESH socket per utterance.
 * So the pool now rotates: a connection serves a bounded number of
 * utterances and is then retired, its replacement warmed ahead of time so
 * the handshake hides behind the still-serving sibling. */

export interface PooledConn {
  ws: WebSocket
  key: string
  busy: boolean
  lastUsed: number
  alive: boolean
  utterances: number
}

const pool = new Map<string, PooledConn[]>()

const sweepPool = () => {
  const now = Date.now()
  for (const [key, conns] of pool) {
    pool.set(key, conns.filter(c => {
      if (!c.alive) return false
      if (!c.busy && now - c.lastUsed > CONN_IDLE_MS) {
        try { c.ws.close() } catch { /* ignore */ }
        return false
      }
      return true
    }))
    if (pool.get(key)!.length === 0) pool.delete(key)
  }
}
const sweepTimer = setInterval(sweepPool, 60_000)
sweepTimer.unref?.()

const parseHeaderBody = (message: string): { headers: Record<string, string>; body: string } => {
  const lines = message.split('\n')
  const headers: Record<string, string> = {}
  let lineIdx = 0
  for (; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!.trim()
    if (!line) break
    const idx = line.indexOf(':')
    if (idx === -1) continue
    headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  let body = ''
  for (let i = lineIdx + 1; i < lines.length; i++) body += lines[i] + '\n'
  return { headers, body }
}

const baseHeaders = (): Record<string, string> => ({
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' +
    ` (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36` +
    ` Edg/${CHROMIUM_MAJOR}.0.0.0`,
  'Accept-Encoding': 'gzip, deflate, br, zstd',
  'Accept-Language': 'en-US,en;q=0.9',
  Pragma: 'no-cache',
  'Cache-Control': 'no-cache',
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
  'Sec-WebSocket-Version': '13',
  Cookie: `muid=${generateMuid()};`,
})

const makeMessage = (headerObj: Record<string, string>, content: string): string => {
  let header = ''
  for (const key of Object.keys(headerObj)) header += `${key}: ${headerObj[key]}\r\n`
  return `${header}\r\n${content}`
}

const configContent = JSON.stringify({
  context: {
    synthesis: {
      audio: {
        metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: true },
        outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
      },
    },
  },
})

// open a fresh Edge connection and send the one-time speech.config — resolves
// once the socket is up so the caller can start an utterance immediately.
// A hung TLS/WS handshake used to park the whole TTS pipeline until the
// client's 35s abort — fail fast so the retry path opens a fresh socket.
const OPEN_TIMEOUT_MS = 8_000
const openConnection = async (key: string, connectId: string): Promise<PooledConn> => {
  const secMsGec = generateSecMsGec()
  return new Promise((resolve, reject) => {
    const params = new URLSearchParams({
      ConnectionId: connectId,
      TrustedClientToken: EDGE_API_TOKEN,
      'Sec-MS-GEC': secMsGec,
      'Sec-MS-GEC-Version': `2-${CHROMIUM_VERSION}`,
    })
    const url = `${EDGE_SPEECH_URL}?${params.toString()}`
    const ws = new WebSocket(url, { headers: baseHeaders() })
    const conn: PooledConn = { ws, key, busy: false, lastUsed: Date.now(), alive: false, utterances: 0 }
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { ws.terminate() } catch { /* ignore */ }
      reject(new Error('Edge TTS connection timed out'))
    }, OPEN_TIMEOUT_MS)
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      conn.alive = false
      try { ws.close() } catch { /* ignore */ }
      reject(err)
    }
    ws.on('error', err => fail(new Error(`Edge TTS WebSocket error: ${err.message}`)))
    ws.on('close', () => {
      if (!conn.alive) return
      conn.alive = false
      conn.busy = false
    })
    ws.on('open', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ws.send(makeMessage({
        'Content-Type': 'application/json; charset=utf-8',
        Path: 'speech.config',
        'X-Timestamp': new Date().toString(),
      }, configContent))
      conn.alive = true
      conn.lastUsed = Date.now()
      resolve(conn)
    })
  })
}

// sockets currently opening per key (not yet in the pool) — the warm
// replacement and a synchronous acquire must not both open past the cap
const opening = new Map<string, number>()

const claim = (c: PooledConn): PooledConn => {
  c.busy = true
  c.lastUsed = Date.now()
  return c
}

// which idle socket may serve the next utterance: alive, free, and under its
// utterance quota — least-used first so two siblings share the load instead
// of one sitting under Edge's per-connection rate shaping. Exported for the
// rotation-policy tests.
export const pickUsableConn = (conns: PooledConn[]): PooledConn | undefined =>
  conns
    .filter(c => c.alive && !c.busy && c.utterances < MAX_UTTERANCES_PER_CONN)
    .sort((a, b) => a.utterances - b.utterances)[0]

// a socket that misbehaved or served its quota goes back to Edge's pool of
// IP addresses never — it is retired; the next acquire opens (or finds
// already-warmed) a fresh one. Exported for the rotation-policy tests.
export const shouldRetireConn = (conn: PooledConn): boolean =>
  !conn.alive || conn.utterances >= MAX_UTTERANCES_PER_CONN

const openIntoPool = async (key: string): Promise<void> => {
  opening.set(key, (opening.get(key) ?? 0) + 1)
  try {
    const conn = await openConnection(key, generateMuid())
    pool.set(key, [...(pool.get(key) ?? []), conn])
  } catch {
    /* the caller's loop (or the next request) retries on a fresh socket */
  } finally {
    opening.set(key, Math.max(0, (opening.get(key) ?? 1) - 1))
  }
}

// when every serving socket is close to its utterance quota, open a successor
// now so the rotation never makes a request wait for a handshake
const maybeWarmReplacement = (key: string) => {
  const list = (pool.get(key) ?? []).filter(c => c.alive)
  const openingNow = opening.get(key) ?? 0
  if (!list.length || list.length + openingNow > POOL_MAX_PER_KEY) return
  const allNearCap = list.every(
    c => MAX_UTTERANCES_PER_CONN - c.utterances <= WARM_AHEAD_UTTERANCES,
  )
  if (allNearCap) void openIntoPool(key)
}

const acquireConnection = async (key: string): Promise<PooledConn> => {
  for (;;) {
    const usable = pickUsableConn(pool.get(key) ?? [])
    if (usable) return claim(usable)
    const alive = (pool.get(key) ?? []).filter(c => c.alive).length
    const openingNow = opening.get(key) ?? 0
    if (alive + openingNow >= POOL_MAX_PER_KEY) {
      // all sockets busy (or dying): wait for one to free up rather than
      // stacking more connections against Edge's throttling
      await new Promise(r => setTimeout(r, 60))
      continue
    }
    await openIntoPool(key)
  }
}

const releaseConnection = (conn: PooledConn) => {
  conn.busy = false
  conn.lastUsed = Date.now()
  const list = pool.get(conn.key) ?? []
  if (shouldRetireConn(conn)) {
    // misbehaved or served its quota: retire it — a replacement has already
    // been (or is being) warmed, so the next request finds a usable socket
    try { conn.ws.close() } catch { /* ignore */ }
    pool.set(conn.key, list.filter(c => c !== conn))
  }
  maybeWarmReplacement(conn.key)
}

// one utterance on a pooled connection; rejects on timeout/error/close and
// always drops the socket on failure (a half-dead connection must never be
// reused — the caller retries on a fresh one)
const speakOn = (
  conn: PooledConn,
  text: string,
  voice: string,
  lang: string,
  ratePct: number,
): Promise<SynthResult> =>
  new Promise((resolve, reject) => {
    const audioChunks: Buffer[] = []
    const boundaries: TTSWordBoundary[] = []
    let settled = false

    const armTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => finish(new Error('Edge TTS timed out')), WS_TIMEOUT_MS)
    }
    let timeout: ReturnType<typeof setTimeout> = setTimeout(() => {
      finish(new Error('Edge TTS timed out'))
    }, WS_TIMEOUT_MS)

    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      conn.ws.removeListener('message', onMessage)
      conn.ws.removeListener('error', onError)
      conn.ws.removeListener('close', onClose)
      if (err) {
        conn.alive = false // never reuse a socket that misbehaved
        try { conn.ws.close() } catch { /* ignore */ }
        reject(err)
      } else if (!audioChunks.length) {
        conn.alive = false
        reject(new Error('No audio data received'))
      } else {
        resolve({ audio: Buffer.concat(audioChunks), boundaries })
      }
    }

    const onMessage = (data: unknown, isBinary: boolean) => {
      armTimeout()
      if (!isBinary) {
        const { headers, body } = parseHeaderBody(String(data))
        if (headers.Path === 'audio.metadata') {
          boundaries.push(...parseMetadata(body.trim()))
        } else if (headers.Path === 'turn.end') {
          finish()
        }
        return
      }
      const buf = data as Buffer
      if (buf.length < 2) return // malformed frame — never crash the process
      const headerLength = buf.readInt16BE(0)
      if (buf.length > headerLength + 2) {
        audioChunks.push(buf.subarray(2 + headerLength))
      }
    }
    const onError = (err: Error) => finish(new Error(`Edge TTS WebSocket error: ${err.message}`))
    const onClose = () => finish(audioChunks.length ? undefined : new Error('WebSocket closed early'))

    conn.ws.on('message', onMessage)
    conn.ws.on('error', onError)
    conn.ws.on('close', onClose)

    const ssml =
      `<speak version="1.0" xml:lang="${escapeXml(lang)}">` +
      `<voice name="${escapeXml(voice)}">` +
      `<prosody rate="${rateToSSML(ratePct)}">${escapeXml(text)}</prosody>` +
      `</voice></speak>`

    conn.ws.send(makeMessage({
      'Content-Type': 'application/ssml+xml',
      Path: 'ssml',
      'X-RequestId': generateMuid(),
      'X-Timestamp': new Date().toString(),
    }, ssml))
  })

export async function synthesizeTTS(
  text: string,
  voice: string,
  lang: string,
  ratePct: number,
): Promise<SynthResult> {
  const key = `${voice}|${lang}|${ratePct}`
  const attempt = async (): Promise<SynthResult> => {
    const conn = await acquireConnection(key)
    try {
      const result = await speakOn(conn, text, voice, lang, ratePct)
      conn.utterances++
      releaseConnection(conn)
      return result
    } catch (err) {
      releaseConnection(conn)
      throw err
    }
  }
  try {
    return await attempt()
  } catch (err) {
    // Edge drops the first connection from time to time (throttling, NAT
    // tear-down) — one immediate retry on a fresh socket recovers most of
    // those; a second failure is a real outage, surface it to the client
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
    return attempt()
  }
}

export function ttsRouter() {
  const router = Router()

  router.get('/tts/voices', async (_req, res) => {
    try {
      res.json(await getTTSVoices())
    } catch (err) {
      console.warn('voices endpoint failed', err)
      res.json(FALLBACK_VOICES)
    }
  })

  router.post('/tts/synthesize', async (req, res) => {
    const text = String(req.body?.text ?? '').trim()
    const voice = String(req.body?.voice ?? '').trim()
    const lang = String(req.body?.lang ?? 'en').trim()
    const rate = Number(req.body?.rate)
    if (!text || !voice) return res.status(400).json({ error: 'text and voice required' })
    if (text.length > 4000) return res.status(400).json({ error: 'text too long' })
    const ratePct = Number.isFinite(rate) ? Math.min(200, Math.max(50, rate)) : 100
    try {
      const { audio, boundaries } = await synthesizeTTS(text, voice, lang, ratePct)
      res.json({
        audio: audio.toString('base64'),
        mime: 'audio/mpeg',
        boundaries,
      })
    } catch (err) {
      console.warn('Edge TTS synthesis failed', err)
      res.status(502).json({ error: err instanceof Error ? err.message : 'synthesis failed' })
    }
  })

  return router
}
