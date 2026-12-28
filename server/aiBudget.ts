/* What a request actually costs, in tokens — and how to keep a conversation
 * inside the window of a model that may be tiny.
 *
 * Two rules shape this module:
 *
 *  - an estimate must be CONSERVATIVE. Guessing too high costs a little
 *    context; guessing too low costs an HTTP 400 the reader cannot explain.
 *  - the budget is the MODEL's budget, not the app's. A 4k local model and a
 *    1M hosted one must both get a request they can accept.
 */

/** Rough token count, script-aware.
 *
 *  CJK is close to one token per character; Latin script close to four
 *  characters per token. Using one factor for both would under-count a
 *  Chinese book by 4× — and that is exactly how a request overruns the
 *  window and comes back as a 400. */
export const estimateTokens = (text: string): number => {
  if (!text) return 0
  let dense = 0
  let sparse = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const cjk = (
      // kana
      (code >= 0x3040 && code <= 0x30ff)
      // CJK symbols, hiragana/katakana ext, CJK unified
      || (code >= 0x3400 && code <= 0x4dbf)
      || (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0xf900 && code <= 0xfaff)
      // hangul
      || (code >= 0xac00 && code <= 0xd7af)
    )
    if (cjk) dense++
    else sparse++
  }
  return dense + Math.ceil(sparse / 4)
}

/** The characters of `text` that fit into `maxTokens` — used to cut a long
 *  source down to a model's window without splitting a word in half. */
export const truncateToTokens = (text: string, maxTokens: number): string => {
  if (maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text
  // binary search on the character count — cheap and exact enough
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(text.slice(0, mid)) <= maxTokens) low = mid
    else high = mid - 1
  }
  const cut = text.slice(0, low)
  const lastBreak = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'))
  return lastBreak > cut.length * 0.6 ? cut.slice(0, lastBreak) : cut
}

export interface ModelWindow {
  context: number
  maxOutput: number
}

/** The input budget for one request: the window minus the answer and the
 *  prompt around it. */
export const inputBudget = (
  caps: ModelWindow,
  overheadTokens = 900,
): { maxInputTokens: number; maxOutputTokens: number } => {
  const maxOutputTokens = Math.max(256, Math.min(4096, caps.maxOutput))
  const maxInputTokens = Math.max(512, caps.context - maxOutputTokens - overheadTokens)
  return { maxInputTokens, maxOutputTokens }
}

/* ---------- conversation trimming ---------- */

export interface TrimmedMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  providerCallId?: string
  name?: string
  toolCalls?: { id: string; name: string; args: Record<string, unknown> }[]
}

export interface TrimResult {
  messages: TrimmedMessage[]
  /** what was cut, in the reader's words — a degradation must be visible */
  notice: string | null
}

/** Keep a tool conversation inside the model's window.
 *
 *  The rules that matter:
 *   - the system message and the question (the last user turn) stay
 *   - a TOOL message is never deleted: its assistant parent must stay too,
 *     or every provider rejects the request as an orphan
 *   - old tool results are CLIPPED (with a marker), old history pairs are
 *     dropped first — a clipped chapter is worse than a dropped question
 *   - trimming never widens the spoiler gate: it only ever removes text */
export const trimConversation = (
  messages: TrimmedMessage[],
  caps: ModelWindow,
  opts: { keepHistoryPairs?: number; toolResultChars?: number } = {},
): TrimResult => {
  const keepHistoryPairs = opts.keepHistoryPairs ?? 2
  const toolResultChars = opts.toolResultChars ?? 4_000
  const { maxInputTokens } = inputBudget(caps, 1_200)

  const total = (): number => estimateTokens(messages.map(messageText).join('\n'))
  if (total() <= maxInputTokens) return { messages, notice: null }

  const notices: string[] = []
  const out = messages.map(m => ({ ...m }))

  // 1. drop old history pairs (a question and its answer) — they are
  //    context, not evidence, and the OLDEST are the least useful. A pair
  //    that owns tool results is never dropped: its results would become
  //    orphans and every provider rejects the request.
  const lastQuestion = out.map(m => m.role).lastIndexOf('user')
  const pairs: number[] = []
  for (let i = 0; i < lastQuestion; i++) {
    const user = out[i]
    const assistant = out[i + 1]
    if (!user || user.role !== 'user') continue
    if (!assistant || assistant.role !== 'assistant') continue
    if (assistant.toolCalls?.length) continue
    if (out[i - 1]?.role === 'tool') continue
    if (out[i + 2]?.role === 'tool') continue
    pairs.push(i)
  }
  const removePairs = (indices: number[]) => {
    let removed = 0
    for (const index of indices) {
      if (total() <= maxInputTokens) break
      out.splice(index - removed, 2)
      removed += 2
      notices.push('Some of the earlier conversation was left out to fit this model’s context.')
    }
  }
  // the older exchanges go first; the most recent ones are kept if they fit
  removePairs(pairs.slice(0, Math.max(0, pairs.length - keepHistoryPairs)))
  // and if even those do not fit, they go too — a request the model cannot
  // accept is worse than a shorter conversation
  if (total() > maxInputTokens) {
    removePairs([...pairs.slice(pairs.length - keepHistoryPairs)].reverse())
  }

  // 2. clip the tool results, oldest first — they are the biggest and the
  //    least load-bearing once the model has read them
  const toolIndexes = out
    .map((m, i) => (m.role === 'tool' ? i : -1))
    .filter(i => i >= 0)
  for (const index of toolIndexes) {
    if (total() <= maxInputTokens) break
    const message = out[index]!
    if (message.content.length <= toolResultChars) continue
    const kept = message.content.slice(0, toolResultChars)
    message.content = `${kept}\n[earlier ${message.name ?? 'tool'} result shortened to fit this model's context]`
    notices.push('The earlier passages were shortened to fit this model’s context.')
  }

  // 3. the freshest result is the best evidence — if the budget is still
  //    not met, it gives up the most, but it keeps as much as it can
  if (total() > maxInputTokens) {
    const lastTool = toolIndexes.length ? out[toolIndexes[toolIndexes.length - 1]!] : null
    if (lastTool && lastTool.role === 'tool') {
      const room = Math.max(200, maxInputTokens - (total() - estimateTokens(lastTool.content)))
      lastTool.content = `${lastTool.content.slice(0, room)}\n[the rest of this result was left out to fit this model's context]`
      notices.push('The last passage was shortened to fit this model’s context.')
    }
  }

  return { messages: out, notice: notices[0] ?? null }
}

const messageText = (message: TrimmedMessage): string => {
  if (message.role === 'tool') return message.content
  if (message.content) return message.content
  if (message.toolCalls?.length) {
    return message.toolCalls.map(call => `${call.name} ${JSON.stringify(call.args)}`).join(' ')
  }
  return ''
}
