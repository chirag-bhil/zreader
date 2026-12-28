import { normalizeName } from './aiContext.ts'

/* Cast name resolution: one place that decides whether a name the reader (or
   the model) used points at exactly one cast entry, several, or none. It is
   pure so the answer is testable without a database or a provider.

   The old lookup used substring containment (`norm.includes(row.norm)` and
   `name.toLowerCase().includes(norm)`), which both picked one of two people
   silently ("Blomkvist" → Rudolf) and collapsed a full name onto a short cast
   entry. Exact, alias and token matching replace it; a tie is reported as
   ambiguous rather than guessed. */

export interface CastCandidate {
  id: string
  name: string
  norm: string
  aliases: string[]
}

export type CastResolution =
  | { kind: 'match'; candidate: CastCandidate; via: 'exact' | 'alias' | 'token' }
  | { kind: 'ambiguous'; query: string; candidates: CastCandidate[] }
  | { kind: 'miss' }

export function resolveName(cast: CastCandidate[], query: string): CastResolution {
  const q = normalizeName(query)
  if (!q) return { kind: 'miss' }

  // today's behaviour: an exact normalised name wins, then a known alias
  const exact = cast.find(candidate => candidate.norm === q)
  if (exact) return { kind: 'match', candidate: exact, via: 'exact' }
  const alias = cast.find(candidate =>
    candidate.aliases.some(known => normalizeName(known) === q))
  if (alias) return { kind: 'match', candidate: alias, via: 'alias' }

  // token match: every word the reader used must be one of the candidate's
  // words. A two-word query can therefore still find "Anna Karenina", and a
  // bare surname finds everyone who shares it — which is the ambiguous case,
  // not a licence to pick one.
  const tokens = q.split(' ').filter(Boolean)
  if (!tokens.some(token => token.length >= 3)) return { kind: 'miss' }
  const hits = cast.filter(candidate => {
    const words = new Set(
      [candidate.norm, ...candidate.aliases]
        .flatMap(known => normalizeName(known).split(' '))
        .filter(Boolean),
    )
    return tokens.every(token => words.has(token))
  })
  if (hits.length === 1) return { kind: 'match', candidate: hits[0]!, via: 'token' }
  if (hits.length > 1) return { kind: 'ambiguous', query, candidates: hits }
  return { kind: 'miss' }
}

/* ---------- local cast harvest ---------- */

const NAME_CONNECTORS = ['of', 'de', 'van', 'von', 'da', 'di', 'la', 'le']

/** sentence-initial common words that are capitalised but are not names */
const NAME_STOPWORDS = new Set([
  'the', 'a', 'an', 'i', 'in', 'on', 'at', 'to', 'of', 'for', 'and', 'but',
  'he', 'she', 'it', 'they', 'we', 'you',
  'me', 'him', 'her', 'them', 'us', 'his', 'hers', 'its', 'their', 'theirs',
  'our', 'ours', 'my', 'mine', 'your', 'yours',
  'who', 'whom', 'whose', 'which', 'what', 'that', 'this', 'these', 'those',
  'there', 'here',
  'why', 'how', 'when', 'where', 'whether', 'if', 'unless', 'while', 'though',
  'although', 'because', 'since', 'until', 'before', 'after', 'once',
  'again', 'also', 'even', 'only', 'just', 'quite', 'very', 'much', 'many',
  'more', 'most', 'some', 'any', 'none', 'both', 'each', 'every', 'either',
  'neither', 'another', 'other', 'others', 'such', 'same', 'own', 'too', 'so',
  'as', 'than', 'then', 'now', 'yet', 'still', 'already', 'always',
  'never', 'often', 'sometimes', 'soon', 'tonight', 'tomorrow', 'today',
  'yesterday', 'perhaps', 'maybe', 'really', 'suddenly',
  'almost', 'altogether', 'besides', 'moreover', 'however', 'therefore',
  'instead', 'indeed', 'away', 'back', 'down',
  'or', 'nor', 'with', 'from', 'into', 'onto', 'upon', 'about', 'above',
  'across', 'against', 'along', 'among', 'around', 'behind', 'below',
  'beneath', 'beside', 'between', 'beyond', 'during', 'except', 'inside',
  'near', 'off', 'out', 'outside', 'over', 'past', 'through',
  'throughout', 'till', 'toward', 'towards', 'under', 'underneath', 'up',
  'within', 'without',
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
  'do', 'does', 'did', 'done', 'being', 'been', 'is', 'are', 'was', 'were', 'am',
  'get', 'got', 'go', 'goes', 'went', 'come', 'comes', 'came', 'say', 'says',
  'said', 'tell', 'told', 'see', 'saw', 'seen', 'know', 'knew', 'think',
  'thought',
  'make', 'made', 'take', 'took', 'give', 'gave', 'look', 'looked', 'feel',
  'felt', 'find', 'found', 'put', 'keep', 'kept', 'let', 'run', 'ran', 'walk',
  'walked', 'turn', 'turned', 'stand', 'stood', 'sit', 'sat', 'speak', 'spoke',
  'hear', 'heard', 'ask', 'asked', 'answer', 'answered', 'begin',
  'began', 'seem', 'seemed', 'want', 'wanted', 'like', 'liked', 'love', 'loved',
  'need', 'needed', 'try', 'tried', 'use', 'used', 'work', 'worked',
  'call', 'called', 'leave', 'left', 'bring', 'brought', 'hold', 'held',
  'write', 'wrote', 'read', 'open', 'opened', 'close', 'closed', 'stay',
  'stayed', 'wait', 'waited', 'stop', 'stopped', 'start', 'started', 'move',
  'moved', 'play', 'played', 'show', 'showed', 'help', 'helped',
  'talk', 'talked', 'remember', 'remembered',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'morning', 'afternoon', 'evening', 'night', 'day', 'days', 'week', 'month',
  'year', 'hour', 'minute', 'moment', 'time',
  'chapter', 'part', 'book', 'volume', 'section', 'page', 'act', 'scene',
  'prologue', 'epilogue', 'contents', 'preface', 'introduction',
  'appendix', 'notes', 'index', 'title', 'author', 'table',
  'mr', 'mrs', 'miss', 'ms', 'sir', 'lady', 'lord', 'god',
  'yes', 'no', 'oh', 'ah', 'well', 'all', 'one', 'two', 'three', 'zero',
  'by', 'not',
])

/** a run of capitalised words, optionally joined by the small connectors that
 *  occur inside personal names ("van", "de", "of"). Horizontal whitespace
 *  only: a line break usually separates a heading from the prose. */
const NAME_RUN = new RegExp(
  String.raw`\b[A-Z][\p{L}'’]*(?:[ \t]+(?:(?:${NAME_CONNECTORS.join('|')})[ \t]+)?[A-Z][\p{L}'’]*)*`,
  'gu',
)

/** a zero-token scan for proper names, so the cast is non-empty without any
 *  provider call. Deliberately conservative: a sentence-initial common word
 *  can be lost, a false positive is worse than a missing minor character. */
export function extractCastCandidates(text: string, opts?: { maxNames?: number }): CastCandidate[] {
  const stripped = text.replace(/\[[^\]]*\]/g, ' ')
  const surfacesByNorm = new Map<string, string[]>()

  for (const match of stripped.matchAll(NAME_RUN)) {
    const surface = match[0].replace(/[ \t]+/g, ' ').trim()
    if (!surface) continue
    // A function word can open a run of capitalised words ("Suddenly Vronsky",
    // "Mr Oblonsky"): drop the leading junk and keep the name behind it.
    const tokens = surface.split(' ')
    while (tokens.length && NAME_STOPWORDS.has((tokens[0] ?? '').toLowerCase())) tokens.shift()
    const first = tokens[0] ?? ''
    if (!first) continue
    // contractions are never names ("I'm", "It’s", "That's")
    if (/['’]/.test(first)) continue
    if (tokens.length === 1 && first.length < 3) continue
    const name = tokens.join(' ')
    const norm = normalizeName(name)
    if (!norm) continue
    const surfaces = surfacesByNorm.get(norm)
    if (surfaces) surfaces.push(name)
    else surfacesByNorm.set(norm, [name])
  }

  // One person, several surface forms: a bare name belongs to the single
  // multi-word candidate it appears in ("Anna" → "Anna Karenina") and a bare
  // surname belongs to the one candidate ending with it. Two owners means we
  // do not guess.
  const multiNorms = [...surfacesByNorm.keys()].filter(norm => norm.includes(' '))
  for (const [singleNorm, surfaces] of [...surfacesByNorm]) {
    if (singleNorm.includes(' ')) continue
    const owners = multiNorms.filter(norm => norm.split(' ').includes(singleNorm))
    if (owners.length !== 1) continue
    const owner = surfacesByNorm.get(owners[0]!)
    if (!owner) continue
    owner.push(...surfaces)
    surfacesByNorm.delete(singleNorm)
  }

  const ranked = [...surfacesByNorm.values()].map(surfaces => {
    const counts = new Map<string, number>()
    for (const surface of surfaces) counts.set(surface, (counts.get(surface) ?? 0) + 1)
    const name = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0]![0]
    const norm = normalizeName(name)
    const aliases: string[] = []
    const seen = new Set<string>([norm])
    for (const surface of surfaces) {
      const aliasNorm = normalizeName(surface)
      if (!aliasNorm || seen.has(aliasNorm)) continue
      seen.add(aliasNorm)
      aliases.push(surface)
    }
    const multiSurface = surfaces.find(surface => surface.includes(' '))
    if (multiSurface) {
      const surname = multiSurface.split(' ').at(-1) ?? ''
      const surnameNorm = normalizeName(surname)
      const owners = [...surfacesByNorm.keys()]
        .filter(other => other === surnameNorm || other.endsWith(` ${surnameNorm}`))
      if (surname.length >= 3 && surnameNorm && owners.length === 1 && !seen.has(surnameNorm)) {
        seen.add(surnameNorm)
        aliases.push(surname)
      }
    }
    return {
      candidate: { id: `cand:${norm}`, name, norm, aliases } satisfies CastCandidate,
      mentions: surfaces.length,
    }
  })

  ranked.sort((a, b) => b.mentions - a.mentions
    || (a.candidate.name < b.candidate.name ? -1 : a.candidate.name > b.candidate.name ? 1 : 0))
  return ranked.slice(0, opts?.maxNames ?? 40).map(entry => entry.candidate)
}
