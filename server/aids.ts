import { Router } from 'express'

const CACHE_MAX = 300
const dictCache = new Map<string, unknown>()
const transCache = new Map<string, unknown>()

function cacheGet(map: Map<string, unknown>, key: string): unknown | undefined {
  const v = map.get(key)
  if (v !== undefined) {
    map.delete(key)
    map.set(key, v)
  }
  return v
}

function cacheSet(map: Map<string, unknown>, key: string, value: unknown) {
  if (map.size >= CACHE_MAX) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

interface DictEntry {
  pos: string
  definitions: { text: string; example: string | null }[]
}

const stripHtml = (s: string) =>
  s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

function normalizeEntries(data: Record<string, unknown>, lang: string): DictEntry[] {
  const list = (data[lang] ?? (lang !== 'en' && data.en) ?? Object.values(data)[0])
  const entries: DictEntry[] = []
  for (const e of (Array.isArray(list) ? list : []) as Record<string, unknown>[]) {
    const definitions: DictEntry['definitions'] = []
    for (const d of (Array.isArray(e.definitions) ? e.definitions : []) as Record<string, unknown>[]) {
      const raw = typeof d.definition === 'string' ? d.definition : ''
      const text = stripHtml(raw)
      if (!text) continue
      const examples = Array.isArray(d.examples) ? d.examples : []
      const example = typeof examples[0]?.text === 'string' ? stripHtml(examples[0].text) : null
      definitions.push({ text, example })
    }
    if (!definitions.length) continue
    entries.push({
      pos: typeof e.partOfSpeech === 'string' ? e.partOfSpeech : '',
      definitions,
    })
  }
  return entries
}

export function aidsRouter() {
  const router = Router()

  router.get('/dict/:lang/:word', async (req, res) => {
    const lang = (req.params.lang ?? 'en').toLowerCase().replace(/[^a-z-]/g, '')
    // Express already URL-decodes params — decoding again turns a literal
    // '%' (e.g. "100%") into a URIError and a permanent 500
    const word = String(req.params.word ?? '').trim().toLowerCase().slice(0, 60)
    if (!word) return res.status(400).json({ error: 'word required' })

    const cacheKey = `${lang}:${word}`
    const cached = cacheGet(dictCache, cacheKey)
    if (cached) return res.json(cached)

    const empty = { word, lang, entries: [] as DictEntry[] }
    try {
      // native wiki first (e.g. hi.wiktionary.org)
      let r = await fetch(
        `https://${lang}.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`,
        { signal: AbortSignal.timeout(8000) },
      )
      if (r.status === 404) {
        cacheSet(dictCache, cacheKey, empty)
        return res.json(empty)
      }
      let entries: DictEntry[] = []
      if (r.ok) {
        const data = await r.json() as Record<string, unknown>
        entries = normalizeEntries(data, lang)
      }
      // fallback: some wikis (e.g. hi) don't implement the REST definition
      // endpoint — en.wiktionary serves other languages via ?language=
      if (!r.ok || !entries.length) {
        const r2 = await fetch(
          `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}?language=${lang}`,
          { signal: AbortSignal.timeout(8000) },
        )
        if (r2.ok) {
          const data = await r2.json() as Record<string, unknown>
          entries = normalizeEntries(data, lang)
        } else if (r2.status === 404) {
          cacheSet(dictCache, cacheKey, empty)
          return res.json(empty)
        }
      }
      const out = { word, lang, entries }
      cacheSet(dictCache, cacheKey, out)
      res.json(out)
    } catch (err) {
      console.warn('Dictionary lookup failed', err)
      res.status(502).json({ error: 'dictionary lookup failed' })
    }
  })

  router.get('/translate', async (req, res) => {
    const text = String(req.query.text ?? '').trim().slice(0, 500)
    const from = String(req.query.from ?? 'autodetect').trim() || 'autodetect'
    const to = String(req.query.to ?? 'en').trim()
    if (!text) return res.status(400).json({ error: 'text required' })

    const cacheKey = `${from}|${to}|${text.slice(0, 250)}`
    const cached = cacheGet(transCache, cacheKey)
    if (cached) return res.json(cached)

    try {
      const r = await fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(from)}|${encodeURIComponent(to)}`,
        { signal: AbortSignal.timeout(8000) },
      )
      const data = await r.json() as {
        responseData?: { translatedText?: string }
        responseStatus?: number
        responseDetails?: string
      }
      // MyMemory reports failures in the envelope, not the HTTP status: a
      // same-language pair comes back with responseDetails = "PLEASE SELECT
      // TWO DISTINCT LANGUAGES" and that banner sitting in translatedText —
      // it must surface as an error, never as a translation the reader reads
      const mmStatus = typeof data?.responseStatus === 'number' ? data.responseStatus : 200
      const mmDetails = typeof data?.responseDetails === 'string' ? data.responseDetails : ''
      if (mmStatus !== 200 && mmDetails) {
        const friendly = /DISTINCT LANGUAGES/i.test(mmDetails)
          ? 'Source and target language are the same — pick two different ones.'
          : /QUOTA|USED ALL|LIMIT/i.test(mmDetails)
            ? 'The free translation service is out of quota for today — try the AI engine instead.'
            : mmDetails
        return res.status(422).json({ error: friendly })
      }
      const translated = data?.responseData?.translatedText
      if (!translated) {
        return res.status(502).json({ error: 'translation failed' })
      }
      const out = { text, from, to, translated }
      cacheSet(transCache, cacheKey, out)
      res.json(out)
    } catch (err) {
      console.warn('Translation failed', err)
      res.status(502).json({ error: 'translation failed' })
    }
  })

  return router
}
