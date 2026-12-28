// Emulated tool calling, rewritten as its own layer.
//
// Why: every model gets the same JSON contract, because a good half of what
// people run (self-hosted, free routers, small models) has no native function
// calling. The old parser accepted AT MOST ONE call per turn and a single
// malformed object in the middle killed every valid call around it — so a model
// that asked for six tools had zero executed and its JSON appeared in the chat
// as the answer. This module parses everything the model could plausibly mean,
// never lets one bad brace hide the good calls, and reports what it could not
// read so the UI can say so instead of printing raw JSON at the reader.

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

/** How many calls one turn may execute — a runaway model cannot spin the loop. */
const MAX_CALLS_PER_TURN = 8

const TOOL_NAMES = ['search_book', 'read_chapter', 'get_character', 'read_more_context', 'list_chapters', 'lookup_character'] as const

/** The key each tool needs when the model wrote a bare value instead of an object. */
const PRIMARY_ARG: Record<string, string> = {
  search_book: 'query',
  read_chapter: 'chapter',
  get_character: 'name',
  read_more_context: '',
  list_chapters: '',
  lookup_character: 'name',
}

export function normalizeToolName(raw: string): string | null {
  const n = raw.toLowerCase().replace(/[^a-z]/g, '')
  for (const name of TOOL_NAMES) {
    if (n === name.replace(/_/g, '')) return name
  }
  // the spellings small models reach for
  if (n === 'search' || n === 'searchbooktool') return 'search_book'
  if (n === 'read' || n === 'readsection') return 'read_chapter'
  if (n === 'character' || n === 'whois' || n === 'getcharacters') return 'get_character'
  return null
}

/** Every balanced {...} run in the text, string-aware. A malformed object is
 *  still returned (and rejected later) — the calls after it must survive. */
export function jsonObjectsIn(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}') {
      if (depth > 0) {
        depth--
        if (depth === 0 && start !== -1) {
          out.push(text.slice(start, i + 1))
          start = -1
        }
      }
    }
  }
  return out
}

/** Turn whatever is in `args`/`arguments`/`parameters`/`input` into arguments. */
function argsFrom(raw: Record<string, unknown>, tool: string): Record<string, unknown> {
  for (const key of ['args', 'arguments', 'parameters', 'input'] as const) {
    const value = raw[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
    if (typeof value === 'string' && value.trim()) {
      const text = value.trim()
      try {
        const parsed = JSON.parse(text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
      } catch { /* not JSON — a bare value, or a broken envelope */ }
      // {"tool":"search_book","args":"query":"Jase Becca"} — the model wrote a
      // broken object here; recover the key and value rather than losing the call
      const pair = text.match(/^"?([a-z_]+)"?\s*[:=]\s*"?([\s\S]*?)"?$/)
      if (pair?.[1] && pair[2] !== undefined && pair[2].trim()) return { [pair[1]]: pair[2].trim() }
      const primary = PRIMARY_ARG[tool]
      if (primary) return { [primary]: text }
      return {}
    }
  }
  const fn = raw.function ?? raw.tool_call ?? raw.call
  if (fn && typeof fn === 'object' && !Array.isArray(fn)) return argsFrom(fn as Record<string, unknown>, tool)
  // no envelope at all: whatever else the object carries is the argument
  const rest = Object.fromEntries(Object.entries(raw).filter(([k]) => !['tool', 'name', 'id', 'type', 'function'].includes(k)))
  return rest
}

/** The tool name in a parsed object, in any of the shapes models emit. */
function toolNameFrom(raw: Record<string, unknown>): string | null {
  const candidates: unknown[] = [raw.tool, raw.name, raw.tool_name, raw.function, raw.tool_call]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      const norm = normalizeToolName(c)
      if (norm) return norm
    }
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      const inner = toolNameFrom(c as Record<string, unknown>)
      if (inner) return inner
    }
  }
  // {"tool": {"name": "search_book", "args": {...}}} — the key holding the object
  for (const value of Object.values(raw)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const inner = toolNameFrom(value as Record<string, unknown>)
      if (inner) return inner
    }
  }
  return null
}

export interface ParsedToolCalls {
  calls: ToolCall[]
  /** the text with every tool-looking scrap removed — what the reader may see */
  text: string
  /** calls that were clearly intended but unreadable (malformed JSON, unknown name) */
  unreadable: number
}

/** Accept the object if it carries a tool name we know, in any envelope. */
function callFromObject(parsed: Record<string, unknown>): ToolCall | null {
  const name = toolNameFrom(parsed)
  if (!name) return null
  const args = argsFrom(parsed, name)
  const cleaned: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    if (v === null || v === undefined) continue
    const key = k.toLowerCase().replace(/[^a-z_]/g, '')
    if (typeof v === 'string') cleaned[key] = v.trim().slice(0, 300)
    else if (typeof v === 'number' || typeof v === 'boolean') cleaned[key] = v
  }
  // a call with no usable argument is a hallucinated shape, not a request
  const primary = PRIMARY_ARG[name]
  if (primary && !String(cleaned[primary] ?? '').trim() && Object.keys(cleaned).length === 0 && name !== 'read_more_context') {
    return null
  }
  return { id: `em_${Math.random().toString(36).slice(2, 8)}`, name, args: cleaned }
}

const TOOL_KEY_RE = /"(?:tool|tool_name|tool_call|function)"\s*:/

/** Strip fences so their inner JSON is scanned like the rest of the text. */
function unfence(text: string): string {
  return text.replace(/```[a-z]*\s*([\s\S]*?)```/gi, (_m, inner: string) => inner)
}

/** Small models get the envelope ALMOST right. Repairing those shapes recovers
 *  the call instead of throwing away work the model actually asked for — the
 *  reported case was exactly {"tool":"search_book","args":"query":"Jase Becca"}. */
function repairSlice(slice: string): Record<string, unknown> | null {
  const fixed = slice
    // "args":"query":"…"  ->  "args":{"query":"…"}
    .replace(/("(?:args|arguments|parameters|input)"\s*:\s*)"([a-z_]+)"\s*:\s*"/gi, '$1{"$2":"')
    // unquoted keys: {tool:"x"} / { tool : "x" }
    .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":')
    // trailing commas and smart quotes
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/[\u201c\u201d]/g, '"')
  if (fixed === slice) return null
  // the repair can open a brace the model never closed ("args":{"query":"…"}
  // is missing the outer }) — close what is open, string-aware
  let depth = 0
  let inString = false
  let escaped = false
  for (const ch of fixed) {
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') depth = Math.max(0, depth - 1)
  }
  const balanced = inString ? `${fixed}"` + '}'.repeat(depth) : fixed + '}'.repeat(depth)
  try {
    const parsed = JSON.parse(balanced)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** Parse the object, repairing the near-miss shapes when needed. */
function parseSlice(slice: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(slice)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    return null
  } catch {
    return repairSlice(slice)
  }
}

/** Every balanced {...} run, outermost first — nested runs included. Unlike
 *  jsonObjectsIn (which only reports runs closing at depth 0), a truncated
 *  envelope still yields the entries it managed to complete. */
function balancedRuns(text: string): string[] {
  const closed: string[] = []
  const stack: number[] = []
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') stack.push(i)
    else if (ch === '}') {
      const start = stack.pop()
      if (start !== undefined) closed.push(text.slice(start, i + 1))
    }
  }
  // innermost completes first; keep the outermost of any nested family
  const out: string[] = []
  for (const slice of closed.reverse()) {
    if (!out.some(prev => prev.includes(slice))) out.push(slice)
  }
  return out
}

/** Every JSON object a model plausibly meant, for the JSON contracts outside
 *  the tool loop (translate, character extraction, mood, dialogue): the whole
 *  answer parsed directly when it is one object, else every balanced run with
 *  near-miss shapes repaired. A truncated envelope therefore still yields its
 *  complete inner objects — one bad brace must not hide its neighbours.
 *  Empty when nothing object-shaped is readable. */
export function looseJsonObjects(text: string): Record<string, unknown>[] {
  if (!text || !text.trim()) return []
  const unfenced = unfence(text).trim()
  const direct = parseSlice(unfenced)
  if (direct) return [direct]
  const out: Record<string, unknown>[] = []
  for (const slice of balancedRuns(unfenced)) {
    const obj = parseSlice(slice)
    if (obj) out.push(obj)
  }
  return out
}

/** The first object of looseJsonObjects — the single-object contracts. */
export function looseJsonObject(text: string): Record<string, unknown> | null {
  return looseJsonObjects(text)[0] ?? null
}

/** Strip an outer markdown fence from a whole answer (not a scan like
 *  unfence): "```json … ```" → the body, for answers that are otherwise
 *  plain text. */
export function unwrapFencedAnswer(text: string): string {
  const trimmed = (text ?? '').trim()
  const m = trimmed.match(/^```[a-z]*\s*\n?([\s\S]*?)\n?```$/i)
  return m ? m[1]!.trim() : trimmed
}

export function parseEmulatedToolCalls(content: string): ParsedToolCalls {
  if (!content || !content.trim()) return { calls: [], text: '', unreadable: 0 }
  let text = unfence(content)
  const calls: ToolCall[] = []
  let unreadable = 0

  const slices = jsonObjectsIn(text)
  for (const slice of slices) {
    const toolish = TOOL_KEY_RE.test(slice)
    const parsed = parseSlice(slice)
    if (parsed) {
      const call = callFromObject(parsed)
      if (call) calls.push(call)
      else if (toolish) unreadable++
    } else if (toolish) {
      unreadable++
    }
    // whatever it was, protocol JSON must never survive into visible text
    if (toolish || parsed) text = text.replace(slice, '')
  }

  // An unbalanced fragment ("{…missing a brace") has no object to scan: treat it
  // as a failed call and cut it, rather than letting braces reach the reader.
  if (!slices.length && TOOL_KEY_RE.test(text)) {
    unreadable++
    const cut = text.indexOf('{')
    text = cut === -1 ? '' : text.slice(0, cut)
  }

  // A few small models skip the envelope and emit only tool names, sometimes
  // repeated — accept that exact shape instead of treating it as an answer.
  if (!calls.length && !unreadable) {
    const tokens = text.trim().split(/\s+/).filter(Boolean)
    if (tokens.length > 0 && tokens.length <= 8) {
      const names = tokens.map(t => normalizeToolName(t))
      if (names.every((n): n is string => !!n)) {
        for (const name of [...new Set(names)]) calls.push({ id: `em_${Math.random().toString(36).slice(2, 8)}`, name, args: {} })
        if (calls.length) text = ''
      }
    }
  }

  // de-duplicate identical calls (models love to repeat themselves)
  const seen = new Set<string>()
  const unique = calls.filter(call => {
    const key = `${call.name}|${JSON.stringify(call.args)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  const cleaned = text
    .replace(/<\/?tool_calls?[^<>]*>?/gi, '')
    .replace(/<arg[^<>]*>[^<>]*<\/[^<>]+>/gi, '')
    .replace(/<arg[^<>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { calls: unique.slice(0, MAX_CALLS_PER_TURN), text: cleaned, unreadable }
}

/** True when the text holds anything that looks like a tool call — used to stop
 *  raw protocol JSON from ever reaching the reader as an "answer". */
export function looksLikeToolSyntax(text: string): boolean {
  if (!text) return false
  if (/<\/?tool_calls?[^<>]*>?/i.test(text) || /<arg[^<>]*>/i.test(text)) return true
  const body = unfence(text)
  if (!TOOL_KEY_RE.test(body)) return false
  // a balanced object carrying the key, or a fragment that is plainly an attempt
  return jsonObjectsIn(body).some(slice => TOOL_KEY_RE.test(slice)) || body.trim().startsWith('{')
}

/** Remove every tool-looking scrap from a finished answer. */
export function stripToolSyntax(text: string): string {
  if (!text || !looksLikeToolSyntax(text)) return text
  const { text: cleaned } = parseEmulatedToolCalls(text)
  return cleaned
}
