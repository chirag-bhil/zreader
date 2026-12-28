import { Router } from 'express'
import { getDb } from './db.ts'
import { callProviderWithRetry, loadConfigFor } from './ai.ts'

// chapter mood classification for the adaptive atmosphere features.
// Token discipline: the client sends a small text SAMPLE (evenly spaced
// windows, ~1.5k chars max), the AI answers with one tiny JSON object
// (~15 tokens), and the result is cached in section_moods forever — so a
// whole book costs roughly one small call per chapter, exactly once.
// Without an AI key, a server-side lexicon scorer answers instead.

export const MOODS = ['calm', 'tense', 'sad', 'joyful', 'romantic', 'dark', 'energetic', 'neutral'] as const
export type Mood = typeof MOODS[number]
const CLASSIFIER_VERSION = 'mood-v2'

const LEXICON: Record<Exclude<Mood, 'neutral'>, string[]> = {
  calm: ['calm', 'peace', 'quiet', 'still', 'serene', 'gentle', 'soft', 'tranquil', 'rest', 'slow', 'breeze', 'warm', 'kind', 'sweet', 'comfort', 'hushed', 'drowsy', 'sleep', 'night'],
  tense: ['tense', 'fear', 'dread', 'afraid', 'terror', 'gasp', 'shiver', 'panic', 'chase', 'danger', 'knife', 'blood', 'scream', 'shadow', 'darkness', 'tremble', 'breath', 'run', 'flee', 'threat', 'suddenly', 'heart pounded', 'gripped'],
  sad: ['sad', 'tears', 'cry', 'wept', 'grief', 'loss', 'alone', 'lonely', 'mourn', 'heartbroken', 'pain', 'regret', 'farewell', 'death', 'died', 'broken', 'empty', 'missed', 'sorrow'],
  joyful: ['joy', 'happy', 'laughed', 'smile', 'delight', 'celebrate', 'glad', 'wonder', 'amazing', 'beautiful', 'love', 'cheer', 'dance', 'sun', 'summer', 'victory', 'gift', 'dream', 'fun'],
  romantic: ['romance', 'kiss', 'embrace', 'lover', 'passion', 'heartbeat', 'desire', 'beloved', 'wedding', 'bride', 'sweetheart', 'woo', 'intimate', 'caress', 'blush', 'yearn'],
  dark: ['dark', 'evil', 'wicked', 'shadow', 'gloom', 'corrupt', 'monster', 'nightmare', 'haunt', 'curse', 'death', 'sin', 'hell', 'vile', 'cruel', 'savage', 'blood', 'bone', 'decay'],
  energetic: ['energy', 'rush', 'battle', 'fight', 'charge', 'fast', 'run', 'race', 'storm', 'roar', 'pulse', 'fire', 'adventure', 'leap', 'punch', 'climb', 'explore', 'wild'],
}

// crude but deterministic local scorer: token overlap per mood, normalized
function scoreLocally(text: string): { mood: Mood; intensity: number } {
  const lower = ` ${text.toLowerCase()} `
  let best: Exclude<Mood, 'neutral'> = 'calm'
  let bestScore = 0
  for (const mood of Object.keys(LEXICON) as Exclude<Mood, 'neutral'>[]) {
    let score = 0
    for (const word of LEXICON[mood]) {
      if (lower.includes(` ${word}`) || lower.includes(` ${word}s `) || lower.includes(` ${word}ed `) || lower.includes(` ${word}ing `)) {
        score += 1
      }
    }
    if (score > bestScore) {
      bestScore = score
      best = mood
    }
  }
  const intensity = bestScore ? Math.min(1, 0.35 + bestScore * 0.12) : 0.3
  return bestScore ? { mood: best, intensity } : { mood: 'neutral', intensity: 0.2 }
}

const extractJson = (raw: string): unknown => {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced?.[1] ?? raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
}

// minimal openai-compatible call (no provider presets needed — reuse the AI
// config the user already set; mirror of ai.ts's openai adapter)
async function classifyWithAI(text: string, title: string): Promise<{ mood: Mood; intensity: number }> {
  const cfg = loadConfigFor('mood')
  if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) throw new Error('no-config')
  const system = `You classify the mood of a chapter of a book for a reading app.
Reply with ONLY valid JSON, no prose: {"mood": "<one of: ${MOODS.join(', ')}>", "intensity": <number 0.0 to 1.0>}
Choose the single dominant mood and how strongly it is present.`
  // full provider adapter (openai/anthropic/gemini + opencode retry), not a
  // hard-coded chat/completions call — Claude and Gemini users get AI moods
  const raw = await callProviderWithRetry(cfg, system, `Chapter title: ${title || '(untitled)'}\n\nSample of the chapter text:\n${text}`, {
    maxTokens: 1024,
    timeoutMs: 30_000,
    deadlineAt: Date.now() + 60_000,
    kind: 'mood',
    reasoningBudget: 256,
  })
  const parsed = extractJson(raw) as
    | { mood?: unknown; intensity?: unknown }
    | null
  const mood = parsed?.mood
  const intensity = parsed?.intensity
  if (typeof mood !== 'string' || !(MOODS as readonly string[]).includes(mood)) {
    throw new Error('bad-mood-response')
  }
  const n = Number(intensity)
  return {
    mood: mood as Mood,
    intensity: Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5,
  }
}

function classifierKey(): string {
  // keyed by the MOOD task's model — swapping it invalidates old moods
  const cfg = loadConfigFor('mood')
  return `${CLASSIFIER_VERSION}:${cfg.apiKey && cfg.baseUrl && cfg.model ? `ai:${cfg.model}` : 'local'}`
}

async function classifyMood(text: string, title: string): Promise<{
  mood: Mood
  intensity: number
  source: 'ai' | 'local'
}> {
  let mood: Mood = 'neutral'
  let intensity = 0.2
  let source: 'ai' | 'local' = 'local'
  const cfg = loadConfigFor('mood')
  const configured = !!(cfg.apiKey && cfg.baseUrl && cfg.model)
  if (configured) {
    try {
      const r = await classifyWithAI(text, title)
      mood = r.mood
      intensity = r.intensity
      source = 'ai'
    } catch (err) {
      const message = err instanceof Error ? err.message : 'mood failed'
      console.warn('AI mood classification failed, using local', message)
      const l = scoreLocally(text)
      mood = l.mood
      intensity = l.intensity
    }
  } else {
    const l = scoreLocally(text)
    mood = l.mood
    intensity = l.intensity
  }
  return { mood, intensity, source }
}

// the key under which this classification is cached: AI results pin the
// model; lexicon results pin the local scorer — never the AI key, so one
// transient failure can never masquerade as an AI mood forever
const cacheKeyFor = (source: 'ai' | 'local'): string =>
  source === 'ai' ? classifierKey() : `${CLASSIFIER_VERSION}:local`

export function moodRouter() {
  const router = Router()

  router.get('/mood/:bookId/:section', (req, res) => {
    const bookId = req.params.bookId
    const section = Number(req.params.section)
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    if (!Number.isInteger(section) || section < 0) {
      return res.status(400).json({ error: 'invalid section' })
    }
    const hash = String(req.query.hash ?? '').trim()
    const cached = hash
      ? getDb().getSectionMood(bookId, section, hash, classifierKey())
      : undefined
    res.json(cached
      ? { cached: true, mood: cached.mood, intensity: cached.intensity, source: cached.source }
      : { cached: false, mood: null, intensity: null, source: null })
  })

  // re-classify a book: drop every cached section mood so the next chapter
  // load classifies afresh (with the AI provider once one is configured) —
  // lexicon-era classifications would otherwise stay forever
  router.delete('/mood/:bookId', (req, res) => {
    const bookId = req.params.bookId
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    getDb().clearSectionMoods(bookId)
    getDb().clearMoodContexts(bookId)
    res.json({ ok: true })
  })

  // classify a section (idempotent): returns the cached result when present,
  // otherwise classifies, caches, and returns. The body carries a small text
  // sample (~1.5k chars) so AI token use stays tiny; capped server-side.
  router.post('/mood/:bookId/:section', async (req, res) => {
    const bookId = req.params.bookId
    const section = Number(req.params.section)
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    if (!Number.isInteger(section) || section < 0) {
      return res.status(400).json({ error: 'invalid section' })
    }
    const contentHash = String(req.body?.contentHash ?? '').trim()
    if (!/^[a-f0-9]{8,64}$/.test(contentHash)) {
      return res.status(400).json({ error: 'content hash required' })
    }
    // an AI miss leaves a lexicon-scored row under the local key — a later
    // AI-key lookup re-runs the AI instead of reading it back as "AI quality".
    // (No-AI readers never reach POST, so local rows here are always
    // consolation prizes from an earlier failure, never the steady state.)
    const key = classifierKey()
    const aiCached = getDb().getSectionMood(bookId, section, contentHash, key)
    if (aiCached?.source === 'ai') {
      return res.json({ cached: true, mood: aiCached.mood, intensity: aiCached.intensity, source: aiCached.source })
    }
    const text = String(req.body?.text ?? '').trim().slice(0, 2000)
    const title = String(req.body?.title ?? '').trim().slice(0, 200)
    if (text.length < 40) {
      return res.status(400).json({ error: 'text sample too small' })
    }

    const { mood, intensity, source } = await classifyMood(text, title)

    getDb().setSectionMood({
      book_id: bookId,
      section_index: section,
      mood,
      intensity,
      source,
      content_hash: contentHash,
      classifier_key: cacheKeyFor(source),
      created_at: Date.now(),
    })
    res.json({ cached: false, mood, intensity, source })
  })

  router.get('/mood/:bookId/:section/context/:hash', (req, res) => {
    const bookId = req.params.bookId
    const section = Number(req.params.section)
    const hash = String(req.params.hash ?? '').trim()
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    if (!Number.isInteger(section) || section < 0 || !/^[a-f0-9]{8,64}$/.test(hash)) {
      return res.status(400).json({ error: 'invalid mood context' })
    }
    const cached = getDb().getMoodContext(bookId, section, hash, classifierKey())
    res.json(cached
      ? { cached: true, mood: cached.mood, intensity: cached.intensity, source: cached.source }
      : { cached: false, mood: null, intensity: null, source: null })
  })

  router.post('/mood/:bookId/:section/context', async (req, res) => {
    const bookId = req.params.bookId
    const section = Number(req.params.section)
    if (!getDb().getBook(bookId)) return res.status(404).json({ error: 'book not found' })
    if (!Number.isInteger(section) || section < 0) {
      return res.status(400).json({ error: 'invalid section' })
    }
    const contextHash = String(req.body?.contextHash ?? '').trim()
    if (!/^[a-f0-9]{8,64}$/.test(contextHash)) {
      return res.status(400).json({ error: 'context hash required' })
    }
    const key = classifierKey()
    const aiCached = getDb().getMoodContext(bookId, section, contextHash, key)
    if (aiCached?.source === 'ai') {
      return res.json({ cached: true, mood: aiCached.mood, intensity: aiCached.intensity, source: aiCached.source })
    }
    const text = String(req.body?.text ?? '').trim().slice(0, 2400)
    const title = String(req.body?.title ?? '').trim().slice(0, 200)
    if (text.length < 40) {
      return res.status(400).json({ error: 'text sample too small' })
    }
    const { mood, intensity, source } = await classifyMood(text, title)
    getDb().setMoodContext({
      book_id: bookId,
      section_index: section,
      context_hash: contextHash,
      mood,
      intensity,
      source,
      classifier_key: cacheKeyFor(source),
      created_at: Date.now(),
    })
    res.json({ cached: false, mood, intensity, source })
  })

  return router
}
