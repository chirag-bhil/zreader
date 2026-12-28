export type AiPromptKind = 'lookup' | 'translate'

const PLACEHOLDERS = new Set(['text', 'paragraph', 'langname'])
const REQUIRED: Record<AiPromptKind, string[]> = {
  lookup: ['text', 'paragraph', 'langname'],
  translate: ['text', 'langname'],
}
const BUILTIN_IDS: Record<AiPromptKind, Set<string>> = {
  lookup: new Set(['context', 'simple', 'deep', 'teacher', 'custom']),
  translate: new Set(['natural', 'literal', 'formal', 'casual', 'idiomatic', 'custom']),
}

export type PromptValidation =
  | { ok: true; template: string }
  | { ok: false; message: string }

export function validatePromptTemplate(kind: AiPromptKind, input: unknown): PromptValidation {
  if (typeof input !== 'string') return { ok: false, message: 'prompt template is required' }
  const template = input.trim()
  if (!template) return { ok: false, message: 'prompt template is required' }
  if (template.length > 4_000) return { ok: false, message: 'prompt template must be 4,000 characters or fewer' }

  const found = [...template.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)].map(m => m[1]!)
  const unknown = [...new Set(found.filter(name => !PLACEHOLDERS.has(name)))]
  if (unknown.length) return { ok: false, message: `unsupported placeholder: {${unknown[0]}}` }
  const missing = REQUIRED[kind].filter(name => !found.includes(name))
  if (missing.length) return { ok: false, message: `prompt must include {${missing[0]}}` }
  return { ok: true, template }
}

export function validatePromptSelection(
  kind: AiPromptKind,
  id: unknown,
  custom: unknown,
  getSaved: (id: string) => { kind: string; template: string } | undefined,
): { ok: true } | { ok: false; message: string } {
  if (typeof id !== 'string' || !id.trim()) return { ok: false, message: `${kind} prompt selection is required` }
  const selected = id.trim()
  if (selected === 'custom') {
    const result = validatePromptTemplate(kind, custom)
    return result.ok ? { ok: true } : result
  }
  if (selected.startsWith('prompt:')) {
    const savedId = selected.slice('prompt:'.length)
    const saved = savedId ? getSaved(savedId) : undefined
    if (!saved || saved.kind !== kind) return { ok: false, message: 'saved prompt was not found for this prompt type' }
    const result = validatePromptTemplate(kind, saved.template)
    return result.ok ? { ok: true } : result
  }
  if (!BUILTIN_IDS[kind].has(selected)) {
    return { ok: false, message: `unknown ${kind} prompt: ${selected}` }
  }
  return { ok: true }
}
