/* What a provider will accept on the wire.
 *
 * Every optional request parameter is a chance to be answered with HTTP 400,
 * and a 400 kills the feature it belongs to. This module decides what to send,
 * learns from a provider that refuses one, and never sends it again.
 *
 * Nothing here assumes a provider: a model id is a hint, a refusal is
 * evidence, and the reader can override either (per model, in Settings → AI).
 *
 * The rule that matters most: an optional parameter is OFF unless the model
 * is known to want it. A request that carries only what the model asked for
 * is the one request shape every provider understands.
 */

export type RequestParam =
  | 'reasoning'
  | 'response_format'
  | 'temperature'
  | 'max_tokens'
  | 'max_completion_tokens'
  | 'tools'
  | 'tool_choice'

export interface WireTarget {
  provider: string
  baseUrl: string
  model: string
}

/** What this model accepts. */
export interface WireSupport {
  /** the model has a thinking channel we may bound */
  reasoning: boolean
  /** the endpoint can be asked for strict JSON */
  jsonMode: boolean
  /** the model accepts a temperature other than its fixed default */
  temperature: boolean
  /** the model wants `max_completion_tokens` instead of `max_tokens` */
  completionTokens: boolean
}

/** The shape a reasoning budget takes on the wire. */
export type ReasoningShape = 'none' | 'max_tokens' | 'effort'

export interface WireOverride {
  /** force the thinking budget on or off for this model */
  reasoning?: boolean
}

/** the reader's override for one model, if any (keys are lowercased) */
export const wireOverrideFor = (
  model: string,
  overrides?: Record<string, WireOverride | undefined>,
): WireOverride | undefined => overrides?.[model.trim().toLowerCase()]

const hostOf = (raw: string): string => {
  const value = (raw ?? '').trim()
  if (!value) return ''
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase()
  } catch {
    return value.split('/')[0].split(':')[0].toLowerCase()
  }
}

// OpenAI's own reasoning family: o1/o3/o4 and gpt-5. These want
// `max_completion_tokens`, refuse a temperature, and speak `reasoning_effort`
// rather than a thinking-token budget.
const OPENAI_REASONING = /(?:^|[/:\-_])o[134](?:[-.\/]|$)|\bgpt-?5\b/

// Everything else that thinks out loud. The `reasoning: { max_tokens }` shape
// is the gateway convention (OpenRouter and the proxies that copy it).
const THINKING_MODEL = /deepseek-?r1|\bqwq\b|thinking|reasoner|reasoning|magistral[^/]*small[^/]*2509|kimi[^/]*thinking|step-?fun/

// Hosts that speak their own dialect: a `reasoning` object means nothing to
// them (OpenAI wants reasoning_effort, Anthropic wants `thinking`, Gemini
// wants thinkingConfig), so the budget is not sent there at all.
const OWN_DIALECT_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
])

/** How the thinking budget must be phrased for this model + host. */
export function reasoningShape(target: WireTarget): ReasoningShape {
  const model = (target.model ?? '').toLowerCase()
  const host = hostOf(target.baseUrl)
  if (OPENAI_REASONING.test(model)) {
    // OpenAI itself takes `reasoning_effort`; a gateway in front of it takes
    // the same key, but only the direct host is certain to understand it
    return host === 'api.openai.com' ? 'effort' : 'none'
  }
  if (THINKING_MODEL.test(model)) {
    return OWN_DIALECT_HOSTS.has(host) ? 'none' : 'max_tokens'
  }
  return 'none'
}

/** What this model accepts on the wire. */
export function wireSupport(target: WireTarget, overrides?: WireOverride): WireSupport {
  const model = (target.model ?? '').toLowerCase()
  const shape = reasoningShape(target)
  const reasoning = overrides?.reasoning ?? (shape !== 'none')
  return {
    reasoning,
    jsonMode: true,
    // a reasoning model fixes its own temperature — sending one is a 400
    temperature: !OPENAI_REASONING.test(model) && !THINKING_MODEL.test(model),
    completionTokens: OPENAI_REASONING.test(model),
  }
}

/* ---------- what a provider has already refused ---------- */

const rejections = new Map<string, Set<RequestParam>>()

const rejectionKey = (target: WireTarget): string =>
  `${hostOf(target.baseUrl)}|${(target.provider ?? '').toLowerCase()}|${(target.model ?? '').toLowerCase()}`

/** Remember that this provider refused a parameter — for the rest of the
 *  session, so the next call does not pay for the same 400 again. */
export function noteRejectedParam(target: WireTarget, param: RequestParam): void {
  const key = rejectionKey(target)
  const set = rejections.get(key) ?? new Set<RequestParam>()
  set.add(param)
  rejections.set(key, set)
}

/** The parameters this provider has refused so far. */
export function rejectedParams(target: WireTarget): RequestParam[] {
  return [...(rejections.get(rejectionKey(target)) ?? [])]
}

/** Forget everything (a settings change means the reader may have moved). */
export function clearRejectedParams(): void {
  rejections.clear()
}

/** Every refusal the session has learned about — the reader is entitled to
 *  know what the app decided to stop sending to which provider. */
export function listRejectedParams(): { provider: string; model: string; baseUrl: string; params: RequestParam[] }[] {
  return [...rejections.entries()].map(([key, params]) => {
    const [origin = '', provider = '', model = ''] = key.split('|')
    return { provider, model, baseUrl: origin, params: [...params] }
  })
}

/** the name a parameter has in the reader's language */
export const PARAM_LABELS: Record<RequestParam, string> = {
  reasoning: 'the thinking budget',
  response_format: 'JSON mode',
  temperature: 'the temperature',
  max_tokens: 'the output limit',
  max_completion_tokens: 'the output limit',
  tools: 'tool definitions',
  tool_choice: 'the tool choice',
}

/* ---------- reading a refusal ---------- */

const PARAM_NEEDLES: Record<RequestParam, string> = {
  reasoning: 'reasoning',
  response_format: 'response_format',
  temperature: 'temperature',
  max_tokens: 'max_tokens',
  max_completion_tokens: 'max_completion_tokens',
  tools: 'tools',
  tool_choice: 'tool_choice',
}

/** Which parameter did the provider choke on? Providers usually name it
 *  ("Unsupported parameter: 'max_tokens'…"), but not always — so the message
 *  is scanned too, and only for parameters we actually sent. */
export function detectRejectedParam(body: string, sent: RequestParam[]): RequestParam | null {
  const text = body ?? ''
  if (!text || !sent.length) return null
  let named = ''
  let message = text
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const err = parsed.error && typeof parsed.error === 'object'
      ? parsed.error as Record<string, unknown>
      : null
    const rawParam = err?.param ?? parsed.param
    if (typeof rawParam === 'string') named = rawParam.trim().toLowerCase()
    const msg = err?.message ?? parsed.message
    if (typeof msg === 'string') message = msg
  } catch {
    /* a plain-text error body */
  }
  // the provider's own field wins
  for (const param of sent) {
    const needle = PARAM_NEEDLES[param]
    if (named && (named === needle || named.replace(/-/g, '_') === needle)) return param
  }
  // otherwise look for the name in the message
  for (const param of sent) {
    const needle = PARAM_NEEDLES[param]
    if (message.toLowerCase().includes(needle)) return param
  }
  return null
}

/** Does this error look like a complaint about a request PARAMETER? A 400
 *  that says nothing of the kind (a gateway that wants a different endpoint,
 *  a bad model name) must not be "fixed" by dropping parameters — that only
 *  burns requests. */
export function looksLikeParamComplaint(body: string): boolean {
  const text = (body ?? '').toLowerCase()
  if (!text) return false
  return /parameter|unsupported|unrecognized|not supported|not allowed|unexpected|invalid value/.test(text)
}

/* ---------- building the request body ---------- */

export interface OpenAiBodyInput {
  target: WireTarget
  model: string
  messages: unknown[]
  maxTokens?: number
  jsonMode?: boolean
  temperature?: number
  reasoningBudget?: number
  tools?: unknown[]
  toolChoice?: string
  stream?: boolean
  /** parameters dropped for THIS request (the ladder) */
  dropped?: ReadonlySet<RequestParam>
  support?: WireSupport
}

export interface BuiltBody {
  body: Record<string, unknown>
  /** the parameters this request actually carried — a refusal names one */
  sent: RequestParam[]
}

/** Build an OpenAI-compatible chat-completions body that only carries what
 *  the target model accepts. */
export function buildOpenAiBody(input: OpenAiBodyInput): BuiltBody {
  const support = input.support ?? wireSupport(input.target)
  const skip = new Set<RequestParam>(input.dropped ?? [])
  for (const param of rejectedParams(input.target)) skip.add(param)
  const sent: RequestParam[] = []

  const body: Record<string, unknown> = { model: input.model, messages: input.messages }
  if (input.stream) body.stream = true

  if (input.temperature != null && support.temperature && !skip.has('temperature')) {
    body.temperature = input.temperature
    sent.push('temperature')
  }

  // The output cap: aggregators reserve credits against it, so it is never
  // omitted — but the NAME depends on the model.
  const cap = input.maxTokens
  if (cap != null && cap > 0) {
    const canCompletion = !skip.has('max_completion_tokens')
    const canMaxTokens = !skip.has('max_tokens')
    if (support.completionTokens && canCompletion) {
      body.max_completion_tokens = cap
      sent.push('max_completion_tokens')
    } else if (canMaxTokens) {
      body.max_tokens = cap
      sent.push('max_tokens')
    } else if (canCompletion) {
      body.max_completion_tokens = cap
      sent.push('max_completion_tokens')
    }
  }

  if (input.jsonMode && support.jsonMode && !skip.has('response_format')) {
    body.response_format = { type: 'json_object' }
    sent.push('response_format')
  }

  if (input.reasoningBudget != null && input.reasoningBudget > 0 && support.reasoning && !skip.has('reasoning')) {
    const shape = reasoningShape(input.target)
    if (shape === 'effort') {
      // OpenAI's dialect: a fixed low effort, not a token budget
      body.reasoning_effort = 'low'
    } else if (shape === 'max_tokens') {
      body.reasoning = { max_tokens: input.reasoningBudget }
    }
    sent.push('reasoning')
  }

  if (input.tools?.length && !skip.has('tools')) {
    body.tools = input.tools
    sent.push('tools')
    if (input.toolChoice && !skip.has('tool_choice')) {
      body.tool_choice = input.toolChoice
      sent.push('tool_choice')
    }
  }

  return { body, sent }
}
