import { createHash } from 'node:crypto'
import { Router } from 'express'
import { getDb, type BookRow } from './db.ts'
import { searchOpenLibrary, type MetadataCandidate } from './enrich.ts'

/* Discover recommendations: a local taste profile (authors, subjects,
   series, language) turns the reader's own library + wishlist + feedback
   into Open Library seeds, then scores every candidate and rotates the
   winners so one author cannot fill the shelf. Everything here is local
   except the catalog lookups; no AI provider is involved. */

const GENERIC_SUBJECTS = new Set([
  'fiction', 'novel', 'novels', 'literature', 'literary', 'general', 'juvenile fiction',
  'large print', 'large type', 'accessible', 'protected daisy', 'in library',
  'overdrive', 'open library', 'english language', 'american fiction',
  'english fiction', 'award winners', 'bestsellers', 'reading level',
])

const SUBJECT_STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'about', 'this', 'that', 'these',
  'those', 'fiction', 'novel', 'novels', 'general', 'juvenile', 'adult', 'young',
  'series', 'book', 'books', 'stories', 'story', 'collection', 'collections',
  'literature', 'literary', 'translations', 'translation', 'english', 'language',
  'new', 'york', 'times', 'bestseller', 'bestsellers', 'award', 'winners',
  'large', 'print', 'type', 'accessible', 'protected', 'daisy', 'library',
  'earth', 'middle', 'world', 'worlds', 'life', 'lives', 'war', 'wars',
  'political', 'social', 'british', 'american', 'european', 'class', 'society',
  'people', 'places', 'imaginary', 'imaginary places', 'human', 'relations',
])

const JUNK_TITLE = /\b(proceedings|conference|study guide|sparknotes|cliffsnotes|summary of|analysis of|companion to|critical essays|unauthorized|letters of|biography)\b/i

const FACET_PREFIX = /^(form|genre|series|person|place|time|subject|topic):\s*/i

export function titleKey(title: string): string {
  return title.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[:;,(\[]/)[0]!
    .replace(/\s+or\s+(?:there|the)\s+.*$/i, '')
    .replace(/\b(the|a|an|trilogy|collection|boxed|omnibus|series|set)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

export function personKey(author: string): string {
  return author.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

export function workKey(title: string, author: string): string {
  return `${titleKey(title)}|${personKey(author)}`
}

export function subjectKey(name: string): string {
  return name.replace(FACET_PREFIX, '')
    .toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split('(')[0]!
    .replace(/[^a-z0-9]+/g, ' ').trim()
}

function subjectTokens(name: string): Set<string> {
  return new Set(subjectKey(name).split(' ').filter(token => token.length > 2 && !SUBJECT_STOP.has(token)))
}

function usableSubject(name: string): boolean {
  const key = subjectKey(name)
  return key.length >= 3 && !GENERIC_SUBJECTS.has(key) && !/^\d{3,4}$/.test(key)
}

function cleanSubjectName(name: string): string {
  const stripped = name.replace(FACET_PREFIX, '').trim()
  return stripped.charAt(0).toLocaleUpperCase() + stripped.slice(1)
}

export interface FeedbackBook {
  key: string
  title: string
  author: string
  subjects?: string[]
  year?: number | null
}

export interface DiscoverFeedback {
  book: FeedbackBook
  preference: 'like' | 'hide'
}

interface ProfileTerm { name: string; key: string; weight: number; tokens: Set<string> }

export interface TasteProfile {
  authors: ProfileTerm[]
  subjects: ProfileTerm[]
  series: Set<string>
  language: string | null
  medianYear: number | null
  excludedWorks: Set<string>
  excludedTitles: Set<string>
  excludedKeys: Set<string>
  hiddenSubjects: Set<string>
  summary: { read: number; saved: number; liked: number; hidden: number }
  coldStart: boolean
  maxAuthorWeight: number
  maxSubjectWeight: number
}

export interface ProfileInput {
  books: (BookRow & { subjects?: string[] })[]
  wishlist: FeedbackBook[]
  feedback: DiscoverFeedback[]
  readingSeconds: Record<string, number>
  annotationCounts: Record<string, number>
  now?: number
}

function normalizeLanguage(code: string | null | undefined): string | null {
  if (!code) return null
  const low = code.trim().toLowerCase()
  const map: Record<string, string> = {
    eng: 'en', fre: 'fr', fra: 'fr', spa: 'es', ger: 'de', deu: 'de', ita: 'it',
    por: 'pt', rus: 'ru', chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko', ara: 'ar',
    hin: 'hi', dut: 'nl', pol: 'pl', swe: 'sv', dan: 'da', fin: 'fi', nor: 'no',
    heb: 'he', ukr: 'uk', vie: 'vi', tha: 'th', ben: 'bn', tam: 'ta',
  }
  return map[low] ?? (low.length >= 2 ? low.slice(0, 2) : null)
}

const ISO3: Record<string, string> = {
  en: 'eng', fr: 'fre', es: 'spa', de: 'ger', it: 'ita', pt: 'por', ru: 'rus',
  zh: 'chi', ja: 'jpn', ko: 'kor', ar: 'ara', hi: 'hin', nl: 'dut', pl: 'pol',
  sv: 'swe', da: 'dan', fin: 'fin', no: 'nor', he: 'heb', uk: 'ukr', vi: 'vie',
  th: 'tha', bn: 'ben', ta: 'tam',
}

function iso3ForLanguage(code: string): string {
  return ISO3[code] ?? code
}

function bookWeight(book: BookRow & { subjects?: string[] }, readingSeconds: number): number {
  let weight = 0.5
  if (book.favorite) weight = Math.max(weight, 3)
  switch (book.status) {
    case 'reading': weight = Math.max(weight, 2); break
    case 'paused': weight = Math.max(weight, 1); break
    case 'completed': weight = Math.max(weight, 1.5); break
    case 'unread': weight = Math.max(weight, 0.5); break
  }
  if (!book.status && book.progress_fraction != null) {
    if (book.progress_fraction >= 0.99) weight = Math.max(weight, 1.5)
    else if (book.progress_fraction >= 0.02) weight = Math.max(weight, 2)
  }
  // time actually spent is engagement, not a rating: a small capped boost
  if (readingSeconds >= 1800) weight += 0.5
  return weight
}

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? null
}

export function buildTasteProfile(input: ProfileInput): TasteProfile {
  const now = input.now ?? Date.now()
  const authorWeights = new Map<string, ProfileTerm>()
  const subjectWeights = new Map<string, ProfileTerm>()
  const series = new Set<string>()
  const excludedWorks = new Set<string>()
  const excludedTitles = new Set<string>()
  const excludedKeys = new Set<string>()
  const hiddenSubjects = new Set<string>()
  const languages = new Map<string, number>()
  const years: number[] = []

  const addAuthor = (name: string, weight: number) => {
    if (!name.trim() || weight <= 0) return
    const key = personKey(name)
    if (!key) return
    const existing = authorWeights.get(key)
    if (existing) existing.weight += weight
    else authorWeights.set(key, { name: name.trim(), key, weight, tokens: new Set() })
  }
  const addSubject = (name: string, weight: number) => {
    if (weight <= 0 || !usableSubject(name)) return
    const key = subjectKey(name)
    const tokens = subjectTokens(name)
    if (!tokens.size) return
    const existing = subjectWeights.get(key)
    if (existing) existing.weight += weight
    else subjectWeights.set(key, { name: cleanSubjectName(name), key, weight, tokens })
  }
  const addSeries = (name: string) => {
    const clean = name.replace(FACET_PREFIX, '').trim()
    if (clean) series.add(clean)
  }
  const addExcluded = (title: string, author: string) => {
    excludedWorks.add(workKey(title, author))
    excludedTitles.add(titleKey(title))
  }

  for (const book of input.books) {
    addExcluded(book.title, book.author)
    const ageDays = Math.max(0, (now - (book.updated_at || book.created_at)) / 86_400_000)
    const recency = book.favorite ? 1 : Math.max(0.35, Math.pow(0.5, ageDays / 60))
    const weight = bookWeight(book, input.readingSeconds[book.id] ?? 0) * recency
      + Math.min(1.5, (input.annotationCounts[book.id] ?? 0) * 0.1)
    if (weight > 0) {
      addAuthor(book.author, weight)
      for (const name of book.subjects ?? []) {
        if (/^series:/i.test(name)) addSeries(name)
        else addSubject(name, weight * 0.35)
      }
      if (book.series) addSeries(book.series)
      const year = Number((book.published_date ?? '').match(/\d{4}/)?.[0])
      if (year > 1000 && year <= new Date(now).getUTCFullYear() + 1) years.push(year)
    }
    const language = normalizeLanguage(book.language)
    if (language) languages.set(language, (languages.get(language) ?? 0) + 1)
  }

  for (const item of input.wishlist) {
    addExcluded(item.title, item.author)
    excludedKeys.add(item.key)
    addAuthor(item.author, 2)
    for (const name of item.subjects ?? []) addSubject(name, 1.5)
  }

  for (const entry of input.feedback) {
    if (entry.preference === 'like') {
      addExcluded(entry.book.title, entry.book.author)
      excludedKeys.add(entry.book.key)
      addAuthor(entry.book.author, 4)
      for (const name of entry.book.subjects ?? []) addSubject(name, 3)
    } else {
      addExcluded(entry.book.title, entry.book.author)
      excludedKeys.add(entry.book.key)
      for (const name of entry.book.subjects ?? []) hiddenSubjects.add(subjectKey(name))
    }
  }

  const authors = [...authorWeights.values()].sort((a, b) => b.weight - a.weight).slice(0, 10)
  const subjects = [...subjectWeights.values()].sort((a, b) => b.weight - a.weight).slice(0, 16)
  const maxAuthorWeight = authors[0]?.weight ?? 0
  const maxSubjectWeight = subjects[0]?.weight ?? 0
  if (maxAuthorWeight > 0) for (const author of authors) author.weight /= maxAuthorWeight
  if (maxSubjectWeight > 0) for (const subject of subjects) subject.weight /= maxSubjectWeight

  const language = [...languages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return {
    authors,
    subjects,
    series,
    language,
    medianYear: median(years),
    excludedWorks,
    excludedTitles,
    excludedKeys,
    hiddenSubjects,
    summary: {
      read: input.books.length,
      saved: input.wishlist.length,
      liked: input.feedback.filter(item => item.preference === 'like').length,
      hidden: input.feedback.filter(item => item.preference === 'hide').length,
    },
    coldStart: authors.length === 0 && subjects.length === 0,
    maxAuthorWeight,
    maxSubjectWeight,
  }
}

interface Seed { kind: 'author' | 'subject'; name: string; key: string; weight: number }

export function buildSeeds(profile: TasteProfile): Seed[] {
  const seeds: Seed[] = []
  const add = (term: ProfileTerm, kind: Seed['kind']) => {
    if (seeds.length < 6) seeds.push({ kind, name: term.name, key: term.key, weight: term.weight })
  }
  for (const author of profile.authors.slice(0, 3)) add(author, 'author')
  for (const subject of profile.subjects.slice(0, 3)) add(subject, 'subject')
  for (const author of profile.authors.slice(3)) add(author, 'author')
  for (const subject of profile.subjects.slice(3)) add(subject, 'subject')
  return seeds
}

export interface ScoredBook extends MetadataCandidate {
  score: number
  reason: string
  matchSubject: string
  source: Seed['kind']
  authorIdentity: string
}

function matchingAuthor(book: MetadataCandidate, profile: TasteProfile): ProfileTerm | null {
  const key = personKey(book.author)
  if (!key) return null
  return profile.authors.find(author => key.includes(author.key)) ?? null
}

function matchingSubject(book: MetadataCandidate, profile: TasteProfile): { term: ProfileTerm; score: number } | null {
  const candidates = (book.subjects ?? []).map(subjectTokens)
  let best: { term: ProfileTerm; score: number } | null = null
  let total = 0
  for (const term of profile.subjects) {
    if (profile.hiddenSubjects.has(term.key)) continue
    if (!candidates.some(tokens => [...term.tokens].some(token => tokens.has(token)))) continue
    total += term.weight
    if (!best || term.weight > best.term.weight) best = { term, score: term.weight }
  }
  return best ? { ...best, score: Math.min(1.5, total) } : null
}

function matchingSeries(book: MetadataCandidate, profile: TasteProfile): string | null {
  if (!profile.series.size) return null
  for (const raw of book.subjects ?? []) {
    if (!/^series:/i.test(raw)) continue
    const name = raw.replace(FACET_PREFIX, '').trim()
    if ([...profile.series].some(known => personKey(known) === personKey(name))) return name
  }
  return null
}

export function scoreCandidate(book: MetadataCandidate, profile: TasteProfile, seed: Seed): ScoredBook {
  let score = 0
  let reason = ''
  const author = matchingAuthor(book, profile)
  if (author) {
    score += author.weight * 35
    reason = `More from ${author.name}`
  }
  const subject = matchingSubject(book, profile)
  if (subject) {
    score += subject.score * 20
    if (!reason) reason = `Because you like ${subject.term.name}`
  }
  if (seed.kind === 'subject') {
    score += seed.weight * 8
    if (!reason) reason = `Popular in ${seed.name}`
  }
  const series = matchingSeries(book, profile)
  if (series) {
    score += 8
    if (!reason) reason = `More from the ${series} series`
  }
  const popularity = Math.min(6, Math.log1p(book.editionCount ?? 0) / Math.log1p(1000) * 6)
  const rating = book.rating != null && (book.ratingCount ?? 0) >= 10
    ? Math.max(0, Math.min(1, (book.rating - 3.2) / 1.6)) * 4
    : 0
  score += popularity + rating
  const year = book.year
  if (profile.medianYear && year) score += Math.max(0, 4 - Math.abs(year - profile.medianYear) / 30 * 4)
  const languages = (book.languages ?? []).map(code => normalizeLanguage(code)).filter(Boolean) as string[]
  if (profile.language && languages.includes(profile.language)) score += 3
  if (book.coverId) score += 2
  // multiple co-authors/translators on an edition must not break the
  // per-author cap: prefer the identity the profile already knows
  const editionAuthor = personKey(book.author)
  const authorIdentity = profile.authors.find(term => editionAuthor.includes(term.key))?.key
    ?? personKey(book.author.split(',')[0] ?? book.author)
  return {
    ...book,
    score: Math.max(0, Math.min(100, score)),
    reason: reason || 'From the catalogue',
    matchSubject: subject ? subject.term.key : '',
    source: seed.kind,
    authorIdentity,
  }
}

export function diversify(scored: ScoredBook[], maxPerAuthor?: number): ScoredBook[] {
  const authorCap = maxPerAuthor ?? 2
  const authors = new Map<string, number>()
  const subjects = new Map<string, number>()
  const works = new Set<string>()
  const out: ScoredBook[] = []
  for (const book of scored) {
    if (out.length >= 12) break
    const work = titleKey(book.title)
    if (!work || works.has(work)) continue
    if ((authors.get(book.authorIdentity) ?? 0) >= authorCap) continue
    if (book.matchSubject && (subjects.get(book.matchSubject) ?? 0) >= 4) continue
    works.add(work)
    authors.set(book.authorIdentity, (authors.get(book.authorIdentity) ?? 0) + 1)
    if (book.matchSubject) subjects.set(book.matchSubject, (subjects.get(book.matchSubject) ?? 0) + 1)
    out.push(book)
  }
  return out
}

export interface DiscoverPick {
  key: string
  title: string
  author: string
  year: number | null
  publisher: string
  language: string
  coverId: number | null
  reason: string
  score: number
}

function publicPick(book: ScoredBook): DiscoverPick {
  return {
    key: book.key,
    title: book.title,
    author: book.author,
    year: book.year,
    publisher: book.publisher,
    language: book.language,
    coverId: book.coverId,
    reason: book.reason,
    score: Math.round(book.score),
  }
}

/* AI search shares the local exclusions (owned / wishlisted / hidden) and
   ranks merged query results against the reader's words. The model only
   proposes catalogue searches; it never supplies the books. */
export interface DiscoveryExclusions { keys: Set<string>; works: Set<string>; titles: Set<string> }

export function loadDiscoveryExclusions(): DiscoveryExclusions {
  const keys = new Set<string>()
  const works = new Set<string>()
  const titles = new Set<string>()
  for (const book of getDb().listBooks()) {
    works.add(workKey(book.title, book.author))
    titles.add(titleKey(book.title))
  }
  const rows = getDb().db.prepare('SELECT metadata FROM discover_wishlist').all() as { metadata: string }[]
  rows.push(...getDb().db.prepare('SELECT metadata FROM discover_feedback').all() as { metadata: string }[])
  for (const row of rows) {
    try {
      const book = JSON.parse(row.metadata) as FeedbackBook
      if (book?.key) keys.add(book.key)
      if (book?.title) {
        works.add(workKey(book.title, book.author ?? ''))
        titles.add(titleKey(book.title))
      }
    } catch { /* a corrupt row never blocks the rest */ }
  }
  return { keys, works, titles }
}

const QUERY_STOP = new Set([
  ...SUBJECT_STOP, 'read', 'reading', 'want', 'wants', 'looking', 'look', 'something',
  'enjoy', 'enjoyed', 'please', 'find', 'give', 'recommend', 'recommendation',
  'recommendations', 'mood', 'would', 'could', 'should', 'anything', 'good', 'great',
  'recent', 'recently', 'feel', 'feels', 'set', 'some', 'any', 'more', 'most', 'very',
])

function normalizeToken(token: string): string {
  return token === 'cosy' ? 'cozy' : token === 'humour' ? 'humor' : token === 'theatre' ? 'theater' : token
}

function queryTokens(text: string): Set<string> {
  return new Set(text.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .map(normalizeToken)
    .filter(token => token.length >= 3 && !QUERY_STOP.has(token)))
}

export function rankAiResults(
  batches: { query: string; books: MetadataCandidate[] }[],
  request: string,
  exclusions: DiscoveryExclusions,
  limit = 12,
): MetadataCandidate[] {
  const requestTokens = queryTokens(request)
  const scored: { book: MetadataCandidate; score: number }[] = []
  const seen = new Set<string>()
  for (const batch of batches) {
    const queryWords = queryTokens(batch.query)
    for (const book of batch.books) {
      if (exclusions.keys.has(book.key)) continue
      if (exclusions.titles.has(titleKey(book.title))) continue
      if (JUNK_TITLE.test(book.title)) continue
      if (exclusions.works.has(workKey(book.title, book.author))) continue
      const work = titleKey(book.title)
      if (!work || seen.has(work)) continue
      seen.add(work)
      const textTokens = new Set([...queryTokens(book.title), ...queryTokens(book.author)])
      let score = 0
      for (const token of requestTokens) if (textTokens.has(token)) score += 12
      for (const token of queryWords) if (textTokens.has(token)) score += 6
      const subjectWords = new Set((book.subjects ?? []).flatMap(name => [...queryTokens(name)]))
      let subjectScore = 0
      for (const token of requestTokens) if (subjectWords.has(token)) subjectScore += 7
      score += Math.min(21, subjectScore)
      score += Math.min(8, Math.log1p(book.editionCount ?? 0) / Math.log1p(1000) * 8)
      if (book.rating != null && (book.ratingCount ?? 0) >= 10) {
        score += Math.max(0, Math.min(1, (book.rating - 3.2) / 1.6)) * 4
      }
      if (book.coverId) score += 2
      scored.push({ book, score })
    }
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map(item => item.book)
}

function loadProfile(): { profile: TasteProfile; notices: string[] } {
  const db = getDb().db
  const books = getDb().listBooks()
  const tagNames = new Map(getDb().listTags().map(tag => [tag.id, tag.name]))
  const subjectsByBook = new Map<string, string[]>()
  for (const membership of getDb().listTagMemberships()) {
    const name = tagNames.get(membership.tag_id)
    if (!name) continue
    const list = subjectsByBook.get(membership.book_id) ?? []
    list.push(name)
    subjectsByBook.set(membership.book_id, list)
  }
  const readingSeconds: Record<string, number> = {}
  const reading = db.prepare('SELECT book_id, SUM(seconds) AS seconds FROM reading_log GROUP BY book_id').all() as { book_id: string; seconds: number }[]
  for (const row of reading) readingSeconds[row.book_id] = row.seconds
  const annotationCounts: Record<string, number> = {}
  const annotations = db.prepare('SELECT book_id, COUNT(*) AS n FROM annotations GROUP BY book_id').all() as { book_id: string; n: number }[]
  for (const row of annotations) annotationCounts[row.book_id] = row.n

  const parseMetadata = (rows: { metadata: string }[]): FeedbackBook[] => rows.flatMap(row => {
    try { return [JSON.parse(row.metadata) as FeedbackBook] } catch { return [] }
  })
  const wishlist = parseMetadata(db.prepare('SELECT metadata FROM discover_wishlist').all() as { metadata: string }[])
  const feedback = (db.prepare('SELECT metadata, preference FROM discover_feedback').all() as { metadata: string; preference: string }[]).flatMap(row => {
    try {
      const book = JSON.parse(row.metadata) as FeedbackBook
      if (row.preference !== 'like' && row.preference !== 'hide') return []
      return [{ book, preference: row.preference } as DiscoverFeedback]
    } catch { return [] }
  })

  const profile = buildTasteProfile({
    books: books.map(book => ({ ...book, subjects: subjectsByBook.get(book.id) ?? [] })),
    wishlist,
    feedback,
    readingSeconds,
    annotationCounts,
  })
  const notices: string[] = []
  if (!books.length && !wishlist.length) notices.push('Add a few books or save some to the wishlist to make recommendations personal.')
  return { profile, notices }
}

export interface RecommendationsResponse {
  books: DiscoverPick[]
  profile: {
    authors: string[]
    subjects: string[]
    coldStart: boolean
    summary: TasteProfile['summary']
  }
  notices: string[]
}

const recommendationCache = new Map<string, { expires: number; body: RecommendationsResponse }>()

function profileCacheKey(profile: TasteProfile): string {
  return createHash('sha1').update(JSON.stringify({
    authors: profile.authors.map(author => [author.key, Math.round(author.weight * 100)]),
    subjects: profile.subjects.map(subject => [subject.key, Math.round(subject.weight * 100)]),
    series: [...profile.series].sort(),
    language: profile.language,
    works: [...profile.excludedWorks].sort(),
    titles: [...profile.excludedTitles].sort(),
    keys: [...profile.excludedKeys].sort(),
    hidden: [...profile.hiddenSubjects].sort(),
    year: profile.medianYear,
    summary: profile.summary,
  })).digest('hex')
}

export async function recommendationsFor(profile: TasteProfile, signal?: AbortSignal, refresh = false): Promise<RecommendationsResponse> {
  const shape = {
    authors: profile.authors.slice(0, 3).map(author => author.name),
    subjects: profile.subjects.slice(0, 3).map(subject => subject.name),
    coldStart: profile.coldStart,
    summary: profile.summary,
  }
  if (profile.coldStart) return { books: [], profile: shape, notices: [] }
  const key = profileCacheKey(profile)
  if (!refresh) {
    const cached = recommendationCache.get(key)
    if (cached && cached.expires > Date.now()) return cached.body
  }

  const seeds = buildSeeds(profile)
  const notices: string[] = []
  const language = profile.language ? iso3ForLanguage(profile.language) : ''
  const settled = await Promise.allSettled(seeds.map(seed => searchOpenLibrary(
    `${seed.kind === 'author' ? `author:"${seed.name}"` : `subject:"${seed.name}"`}${language ? ` language:${language}` : ''}`,
    { limit: 12, includeSubjects: true, signal, paceMs: 300, sort: seed.kind === 'subject' ? 'readinglog' : undefined },
  )))
  const candidates: MetadataCandidate[] = []
  let failed = 0
  settled.forEach(result => {
    if (result.status === 'fulfilled') candidates.push(...result.value)
    else failed++
  })
  if (failed) notices.push(`${failed} of ${seeds.length} catalogue lookups were unavailable; showing the rest.`)
  if (!candidates.length) {
    if (failed === seeds.length) notices.push('Open Library could not be reached. Try again in a minute.')
    return { books: [], profile: shape, notices }
  }

  const scored: ScoredBook[] = []
  seeds.forEach((seed, index) => {
    const batch = settled[index]
    if (!batch || batch.status !== 'fulfilled') return
    for (const book of batch.value) {
      if (seed.kind === 'author' && !personKey(book.author).includes(seed.key)) continue
      if (JUNK_TITLE.test(book.title)) continue
      if (profile.excludedKeys.has(book.key)) continue
      if (profile.excludedTitles.has(titleKey(book.title))) continue
      if (profile.excludedWorks.has(workKey(book.title, book.author))) continue
      scored.push(scoreCandidate(book, profile, seed))
    }
  })
  scored.sort((a, b) => b.score - a.score)
  const authorCap = profile.authors.length < 3 ? 3 : 2
  const picks = diversify(scored, authorCap).map(publicPick)
  const body: RecommendationsResponse = { books: picks, profile: shape, notices }
  if (picks.length) {
    if (recommendationCache.size >= 50) recommendationCache.delete(recommendationCache.keys().next().value!)
    recommendationCache.set(key, { expires: Date.now() + 600_000, body })
  }
  return body
}

export function discoverRouter() {
  const router = Router()

  router.get('/discover/recommendations', async (req, res) => {
    const row = getDb().db.prepare('SELECT value FROM discover_preferences WHERE key = ?').get('personalize') as { value: string } | undefined
    const { profile, notices } = loadProfile()
    if (row?.value !== 'true') {
      return res.json({
        books: [],
        profile: {
          authors: profile.authors.slice(0, 3).map(author => author.name),
          subjects: profile.subjects.slice(0, 3).map(subject => subject.name),
          coldStart: true,
          summary: profile.summary,
        },
        notices: ['Turn on personalized picks to use recommendations.'],
      } satisfies RecommendationsResponse)
    }
    let closed = false
    const controller = new AbortController()
    res.on('close', () => { closed = true; controller.abort() })
    try {
      const body = await recommendationsFor(profile, controller.signal, req.query.refresh === '1')
      if (!closed) res.json({ ...body, notices: [...notices, ...body.notices] })
    } catch {
      if (!closed) res.status(502).json({ error: 'Could not build recommendations right now.' })
    }
  })

  return router
}
