/* What the provider says it was used.
 *
 *  The usage block is the only number that answers "what did this cost?".
 *  Every provider reports it differently — and many report nothing at all.
 *  So this module reads what is there and returns NULL when there is
 *  nothing: a missing usage block is "not reported", never "zero". Showing
 *  0 for a provider that does not say would be a lie.
 */

export interface ProviderUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** what the provider said it cost, in USD — only some providers know */
  costUsd: number | null
}

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0

/** Read the usage of any provider's response. Returns null when the
 *  provider reported nothing — the caller must not turn that into 0. */
export const readUsage = (payload: unknown): ProviderUsage | null => {
  if (!payload || typeof payload !== 'object') return null
  const body = payload as Record<string, unknown>
  const usage = (body.usage ?? body.usageMetadata ?? body) as Record<string, unknown>
  if (!usage || typeof usage !== 'object') return null

  // OpenAI / OpenRouter / most gateways
  const openaiPrompt = num(usage.prompt_tokens)
  const openaiCompletion = num(usage.completion_tokens)
  const openaiTotal = num(usage.total_tokens)
  const openaiCost = typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null

  // Anthropic
  const anthropicPrompt = num(usage.input_tokens) + num(usage.cache_read_input_tokens)
  const anthropicCompletion = num(usage.output_tokens)

  // Gemini
  const geminiPrompt = num(usage.promptTokenCount)
  const geminiCompletion = num(usage.candidatesTokenCount)

  // Ollama / LM Studio (the native API; the compat layer reports OpenAI's)
  const ollamaPrompt = num(usage.prompt_eval_count)
  const ollamaCompletion = num(usage.eval_count)

  const promptTokens = Math.max(openaiPrompt, anthropicPrompt, geminiPrompt, ollamaPrompt)
  const completionTokens = Math.max(openaiCompletion, anthropicCompletion, geminiCompletion, ollamaCompletion)
  const totalTokens = Math.max(
    openaiTotal,
    promptTokens + completionTokens,
    num(usage.totalTokenCount),
  )

  if (!promptTokens && !completionTokens && !totalTokens && openaiCost == null) return null

  return {
    promptTokens,
    completionTokens,
    totalTokens: totalTokens || promptTokens + completionTokens,
    costUsd: openaiCost,
  }
}

/** the rollup the reader sees: requests, tokens, and — only when the
 *  provider said so — the cost */
export interface UsageRollup {
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** null when no provider reported a cost */
  costUsd: number | null
  /** how many calls reported their usage at all */
  reportedCalls: number
  /** per book, when the call belonged to one */
  books: { bookId: string; requests: number; totalTokens: number }[]
}

export const emptyRollup = (): UsageRollup => ({
  requests: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  costUsd: null,
  reportedCalls: 0,
  books: [],
})
