import { useCallback, useEffect, useRef, useState } from 'react'
import {
  X, Trash2, Plus, Pencil, Check, Minus, Download, ArrowLeft, ChevronRight,
  Type, Columns2, Palette, Eye, Gauge, Highlighter, Headphones, Sparkles, Bot,
  MousePointerClick, LibraryBig,
} from 'lucide-react'
import { HIGHLIGHT_COLOR_LIST, highlightColorHex } from '../lib/annotations'
import type { CustomTheme, ReaderSettings, TapZoneMode, ThemeMode, UploadedFont } from '../types'
import { customFontOption, fontOptions, isDarkMode, READING_PRESETS, TEXTURE_PRESETS, themeByName, themeNames, themes, usePrefersDark } from '../settings'
import { aiTest, clearAiDiagnostics, getAiConfig, getAiHealth, listAiModels, listAiModelsDraft, saveAiConfig, createAiPrompt, updateAiPrompt, deleteAiPrompt, type AiHealth, type AiPreset, type AiPrompt, type AiTaskKind, type AiModelCapabilityOverride, type AiToolSupport } from '../api'
import { serverErrorMessage } from '../lib/aiErrors'
import { matchBaseUrlOption } from '../lib/aiBaseUrl'
import { pickChatModel } from '../lib/aiModels'

/** a short "when" for the AI call log — the reader's question is "recently?" */
const relTime = (at: number | null): string => {
  if (!at) return 'never'
  const secs = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (secs < 45) return 'just now'
  if (secs < 3600) return `${Math.round(secs / 60)} min ago`
  return `${Math.round(secs / 3600)} h ago`
}

/** the features that can each run their own model (order = UI order) */
const AI_TASKS: { kind: AiTaskKind; label: string; hint: string }[] = [
  { kind: 'chat', label: 'Assistant chat', hint: 'Ask AI about the book' },
  { kind: 'lookup', label: 'AI dictionary', hint: 'Word & phrase explanations' },
  { kind: 'translate', label: 'AI translation', hint: 'Selection translation' },
  { kind: 'summary', label: 'Summaries', hint: 'Chapter & book summaries' },
  { kind: 'characters', label: 'Character tracker', hint: 'Cast extraction' },
  { kind: 'dialogue', label: 'Theatre dialogue', hint: 'Speaker attribution for multi-voice TTS' },
  { kind: 'mood', label: 'Chapter mood', hint: 'Atmosphere classification' },
]
import { useInstallPrompt } from '../hooks/useInstallPrompt'
import { useIsMobile } from '../hooks/useIsMobile'
import { pushBackHandler } from '../lib/backStack'
import { useEnhancedLibrary } from '../lib/libraryPrefs'
import { BottomSheet } from './BottomSheet'

/** non-chat models a `/models` list is full of — never auto-pick one of these */
export const ALL_ANNOTATION_TOOLS: { id: string; label: string }[] = [  { id: 'highlight', label: 'Highlight' },
  { id: 'underline', label: 'Underline' },
  { id: 'squiggly', label: 'Squiggly' },
  { id: 'note', label: 'Note' },
  { id: 'copy', label: 'Copy' },
  { id: 'quote', label: 'Quote card' },
  { id: 'lookup', label: 'Dictionary' },
  { id: 'translate', label: 'Translate' },
  { id: 'ai', label: 'AI' },
  { id: 'fix', label: 'Fix' },
  { id: 'tts', label: 'Read aloud' },
]

export type SettingsCategory =
  | 'typography'
  | 'layout'
  | 'theme'
  | 'library'
  | 'reading'
  | 'gestures'
  | 'progress'
  | 'annotations'
  | 'tts'
  | 'atmosphere'
  | 'ai'

export interface CategoryMeta {
  id: SettingsCategory
  label: string
  shortLabel: string
  description: string
  icon: typeof Type
}

export const categories: CategoryMeta[] = [
  {
    id: 'typography',
    label: 'Typography & Font',
    shortLabel: 'Typography',
    description: 'Fonts, sizes, line spacing & hyphenation',
    icon: Type,
  },
  {
    id: 'layout',
    label: 'Page & Layout',
    shortLabel: 'Layout',
    description: 'Reading flow, page turn animations & margins',
    icon: Columns2,
  },
  {
    id: 'theme',
    label: 'Themes & Textures',
    shortLabel: 'Themes',
    description: 'Color themes, dark mode & paper textures',
    icon: Palette,
  },
  {
    id: 'library',
    label: 'Library View',
    shortLabel: 'Library',
    description: 'Enhanced shelves home vs. the classic grid',
    icon: LibraryBig,
  },
  {
    id: 'reading',
    label: 'Reading & Display',
    shortLabel: 'Reading',
    description: 'Focus mode, wake lock, brightness & timers',
    icon: Eye,
  },
  {
    id: 'gestures',
    label: 'Gestures & Controls',
    shortLabel: 'Gestures',
    description: 'Tap zones, page gestures & auto-scroll speed',
    icon: MousePointerClick,
  },
  {
    id: 'progress',
    label: 'Navigation & Progress',
    shortLabel: 'Progress',
    description: 'Sticky progress bar & reading time estimates',
    icon: Gauge,
  },
  {
    id: 'annotations',
    label: 'Highlights & Tools',
    shortLabel: 'Highlights',
    description: 'Highlight palette, opacity & selection tools',
    icon: Highlighter,
  },
  {
    id: 'tts',
    label: 'Read Aloud (TTS)',
    shortLabel: 'Read aloud',
    description: 'Speech rate, voices & natural breathing pauses',
    icon: Headphones,
  },
  {
    id: 'atmosphere',
    label: 'Atmosphere & Music',
    shortLabel: 'Atmosphere',
    description: 'Chapter mood detection, CC music & visual FX',
    icon: Sparkles,
  },
  {
    id: 'ai',
    label: 'AI & Lookup',
    shortLabel: 'AI & Lookup',
    description: 'AI assistant, dictionary & translation presets',
    icon: Bot,
  },
]

interface Props {
  settings: ReaderSettings
  fonts: UploadedFont[]
  onUploadFont: (file: File) => void
  onDeleteFont: (id: string) => void
  onChange: (partial: Partial<ReaderSettings>) => void
  onClose: () => void
  onResetBook?: () => void
}

export function Slider({ label, value, min, max, step, format, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (v: number) => string
  onChange: (v: number) => void
}) {
  return (
    <label className="slider">
      {label}
      <input type="range" min={min} max={max} step={step}
        value={value}
        onChange={e => onChange(Number(e.target.value))}
      />
      <span>{format(value)}</span>
    </label>
  )
}

// Readest-style NumberInput: − / + buttons with an editable value field
export function Stepper({ label, value, min = 0, max = 9999, step = 1, onChange }: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  onChange: (v: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => { setDraft(null) }, [value])
  const shown = draft ?? String(value)
  const commit = (raw: string) => {
    setDraft(null)
    const n = Number(raw)
    if (Number.isFinite(n) && raw.trim() !== '') {
      onChange(Math.max(min, Math.min(max, n)))
    }
  }
  return (
    <div className="stepper">
      <span className="stepper-label">{label}</span>
      <div className="stepper-controls">
        <button
          className="pill-btn"
          onClick={() => onChange(Math.max(min, value - step))}
          disabled={value <= min}
          aria-label={`Decrease ${label}`}
        ><Minus size={13} /></button>
        <input
          className="stepper-input"
          value={shown}
          inputMode="decimal"
          aria-label={label}
          onChange={e => setDraft(e.target.value)}
          onFocus={e => e.target.select()}
          onBlur={e => commit(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              commit((e.target as HTMLInputElement).value)
              ;(e.target as HTMLInputElement).blur()
            }
          }}
        />
        <button
          className="pill-btn"
          onClick={() => onChange(Math.min(max, value + step))}
          disabled={value >= max}
          aria-label={`Increase ${label}`}
        ><Plus size={13} /></button>
      </div>
    </div>
  )
}

const cut = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** saved prompt templates: create / rename / edit / delete / use */
export function PromptManager({ kind, saved, activeId, onSelect, onSaved }: {
  kind: 'lookup' | 'translate'
  saved: AiPrompt[]
  activeId: string
  onSelect: (id: string) => void
  onSaved: (list: AiPrompt[]) => void
}) {
  const [draft, setDraft] = useState<{ id?: string; name: string; template: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    if (!draft || !draft.name.trim() || !draft.template.trim()) return
    setBusy(true)
    setError(null)
    try {
      if (draft.id) {
        const p = await updateAiPrompt(draft.id, { name: draft.name, template: draft.template })
        onSaved(saved.map(s => (s.id === p.id ? p : s)))
      } else {
        const p = await createAiPrompt(kind, draft.name, draft.template)
        onSaved([...saved, p])
        // the config stores "prompt:<id>", not the bare uuid — selecting the
        // raw id used to make the immediate save fail ("unknown lookup prompt")
        onSelect(`prompt:${p.id}`)
      }
      setDraft(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save prompt')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    setError(null)
    try {
      await deleteAiPrompt(id)
      onSaved(saved.filter(s => s.id !== id))
      if (activeId === `prompt:${id}`) onSelect(kind === 'lookup' ? 'context' : 'natural')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete prompt')
    }
  }

  return (
    <div className="prompt-manager">
      <div className="prompt-manager-head">
        <span className="prompt-manager-title">Saved templates</span>
        <button
          type="button"
          className="btn ghost small"
          onClick={() => setDraft({ name: '', template: '' })}
          disabled={busy}
        >
          <Plus size={12} /> New template
        </button>
      </div>

      {draft && (
        <div className="prompt-editor">
          <input
            className="prompt-name-input"
            value={draft.name}
            placeholder="Template name (e.g. Simple English, Rhyme)"
            onChange={e => setDraft({ ...draft, name: e.target.value })}
            maxLength={60}
          />
          <textarea
            className="prompt-template-input"
            value={draft.template}
            placeholder={kind === 'lookup'
              ? 'Template. Use {text}, {paragraph} and {langname} — all three are required. Strict JSON output is enforced automatically.'
              : 'Template. Use {text} and {langname}. Return strictly JSON with {"translation": "..."}.'}
            rows={4}
            onChange={e => setDraft({ ...draft, template: e.target.value })}
          />
          <p className="theme-note">
            {kind === 'lookup'
              ? 'Placeholders: {text} = selected word, {paragraph} = surrounding text (required), {langname} = language name (required).'
              : 'Placeholders: {text} = input text (required), {langname} = chosen language name (required).'}
          </p>
          <div className="prompt-editor-actions">
            <button type="button" className="btn ghost small" onClick={() => setDraft(null)}>Cancel</button>
            <button
              type="button"
              className="btn primary small"
              disabled={busy || !draft.name.trim() || !draft.template.trim()}
              onClick={() => void save()}
            >
              {busy ? 'Saving…' : 'Save template'}
            </button>
          </div>
        </div>
      )}

      {error && <p className="proof-error">{error}</p>}

      {saved.length === 0 && !draft && (
        <p className="theme-note">No custom templates saved yet.</p>
      )}

      {saved.length > 0 && (
        <ul className="prompt-list">
          {saved.map(p => {
            const isSelected = activeId === `prompt:${p.id}`
            return (
              <li key={p.id} className={`prompt-item${isSelected ? ' active' : ''}`}>
                <button
                  type="button"
                  className="prompt-item-main"
                  onClick={() => onSelect(`prompt:${p.id}`)}
                  title={p.template}
                >
                  <span className="prompt-item-name">{p.name}</span>
                  <span className="prompt-item-preview">{cut(p.template, 70)}</span>
                </button>
                <div className="prompt-item-actions">
                  <button
                    type="button"
                    className="book-action row-action"
                    title="Edit template"
                    aria-label={`Edit ${p.name}`}
                    onClick={() => setDraft({ id: p.id, name: p.name, template: p.template })}
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    className="book-action row-action book-action-danger"
                    title="Delete template"
                    aria-label={`Delete ${p.name}`}
                    onClick={() => void remove(p.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function SettingsDrawer({ settings, fonts, onUploadFont, onDeleteFont, onChange, onClose, onResetBook }: Props) {
  const { canInstall, isStandalone, promptInstall } = useInstallPrompt()
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
  const isMobile = useIsMobile()
  const [mobileMenu, setMobileMenu] = useState(true)
  const [enhancedLibrary, setEnhancedLibrary] = useEnhancedLibrary()
  useEffect(() => { if (!isMobile) setMobileMenu(true) }, [isMobile])

  // Android hardware back: if in a sub-page on mobile, return to the category menu
  useEffect(() => {
    if (!isMobile || mobileMenu) return
    return pushBackHandler(() => {
      setMobileMenu(true)
      return true
    })
  }, [isMobile, mobileMenu])

  const [tab, setTab] = useState<SettingsCategory>('typography')
  const isDark = isDarkMode(settings.themeMode, usePrefersDark())
  const fontInputRef = useRef<HTMLInputElement>(null)
  const allFonts = [...fontOptions, ...customFontOption(fonts)]

  // custom theme editor draft (null = closed)
  const [customDraft, setCustomDraft] = useState<CustomTheme | null>(null)

  const saveCustomTheme = () => {
    if (!customDraft || !customDraft.name.trim()) return
    const name = customDraft.name.trim().replace(/["'\\\n\r\t]/g, '').slice(0, 60)
    if (!name) return
    if (themeNames.includes(name)) return
    const next: CustomTheme = { ...customDraft, name, label: customDraft.label.trim() || name }
    const exists = settings.customThemes.some(c => c.name === name)
    const customs = exists
      ? settings.customThemes.map(c => c.name === name ? next : c)
      : [...settings.customThemes, next]
    onChange({ customThemes: customs, theme: name })
    setCustomDraft(null)
  }

  const removeCustomTheme = (name: string) => {
    const customs = settings.customThemes.filter(c => c.name !== name)
    onChange(settings.theme === name
      ? { customThemes: customs, theme: 'sepia' }
      : { customThemes: customs })
  }

  const customColor = (c: CustomTheme, mode: 'light' | 'dark', key: 'bg' | 'fg' | 'primary') =>
    c.colors[mode][key]
  const setCustomColor = (mode: 'light' | 'dark', key: 'bg' | 'fg' | 'primary', value: string) => {
    setCustomDraft(prev => {
      if (!prev) return prev
      return { ...prev, colors: { ...prev.colors, [mode]: { ...prev.colors[mode], [key]: value } } }
    })
  }

  const [ai, setAi] = useState<{
    provider: string
    baseUrl: string
    model: string
    apiKey: string
    hasKey: boolean
    keyHint: string | null
    promptId: string
    promptCustom: string
    translatePromptId: string
    translatePromptCustom: string
    chatPromptCustom: string
    summaryPromptCustom: string
    webSearch: 'off' | 'on'
    taskModels?: Partial<Record<AiTaskKind, string>>
    capabilityOverrides?: Record<string, AiModelCapabilityOverride>
    savedLookup: AiPrompt[]
    savedTranslate: AiPrompt[]
    presets: {
      providers: AiPreset[]
      baseUrls: { label: string; url: string; preset?: string }[]
      prompts: { id: string; label: string }[]
      translatePrompts: { id: string; label: string }[]
    }
  } | null>(null)
  const [aiStatus, setAiStatus] = useState<string | null>(null)
  const [aiHealth, setAiHealth] = useState<AiHealth | null>(null)
  const [aiHealthNonce, setAiHealthNonce] = useState(0)
  const [aiSaving, setAiSaving] = useState(false)
  const [aiTesting, setAiTesting] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsStatus, setModelsStatus] = useState<string | null>(null)
  const [modelCustom, setModelCustom] = useState(true)
  const [modelQuery, setModelQuery] = useState('')
  const taskModelSaveRef = useRef<Promise<void>>(Promise.resolve())
  const taskModelVersionRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    getAiConfig().then(cfg => {
      if (!cancelled) {
        setAi({
          ...cfg,
          apiKey: '',
          savedLookup: cfg.savedPrompts?.lookup ?? [],
          savedTranslate: cfg.savedPrompts?.translate ?? [],
        })
        setModelCustom(!cfg.model)
      }
    }).catch(() => {
      if (!cancelled) {
        setAi(null)
        setAiStatus('Could not load the AI settings — the server may be unreachable.')
      }
    })
    return () => { cancelled = true }
  }, [])

  // The AI health surface: what the server is doing right now (configured,
  // cooling down, last failure) plus the log of calls it actually made. Every
  // AI action writes aiStatus, so keying on it refreshes after each action too.
  useEffect(() => {
    let cancelled = false
    const load = () => {
      getAiHealth()
        .then(h => { if (!cancelled) setAiHealth(h) })
        .catch(() => { if (!cancelled) setAiHealth(null) })
    }
    load()
    const timer = window.setInterval(load, 6000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [aiStatus, aiHealthNonce])

  // one honest sentence about whether the AI will work right now
  const aiHealthLine = (() => {
    if (!aiHealth) return null
    if (!aiHealth.configured.key) {
      return { tone: 'warn' as const, text: 'No API key saved — AI features stay off until you add one below.' }
    }
    const cooling = aiHealth.cooldowns[0]
    if (cooling) {
      return {
        tone: 'warn' as const,
        text: `Waiting on the provider — ${Math.ceil(cooling.waitMs / 1000)}s left (rate limit on ${cooling.model || cooling.provider}).`,
      }
    }
    // a failure only matters if it is newer than the last success
    const failed = aiHealth.lastError && aiHealth.lastError.at > (aiHealth.lastSuccessAt ?? 0)
      ? aiHealth.lastError
      : null
    if (failed) return { tone: 'err' as const, text: `Last call failed (${failed.kind}) — ${failed.message}` }
    const total = aiHealth.summary.total
    if (total === 0) {
      return {
        tone: 'ok' as const,
        text: `Configured · ${aiHealth.configured.model ?? 'no model selected yet'} · no calls made in this session.`,
      }
    }
    return {
      tone: 'ok' as const,
      text: `Working · ${aiHealth.configured.model ?? 'model'} · ${total - aiHealth.summary.failed} of ${total} calls succeeded this session.`,
    }
  })()

  // what the typed base URL looks like, for the "Detected …" hint
  const baseUrlDetection = (() => {
    if (!ai) return null
    const match = matchBaseUrlOption(ai.baseUrl, ai.presets.baseUrls)
    if (!match) return null
    const preset = ai.presets.providers.find(p => p.id === match.preset)
    return { label: preset?.label ?? match.label, type: preset?.type ?? 'openai', url: match.url }
  })()

  const onProviderChange = (id: string) => {
    const preset = ai?.presets.providers.find(p => p.id === id)
    // a model the reader typed is theirs — switching presets fills a model
    // only when the field is empty (presets like OpenRouter ship with none;
    // `preset?.model ?? a.model` used to wipe the field with '')
    setAi(a => a
      ? {
        ...a,
        provider: id,
        baseUrl: preset?.baseUrl ?? a.baseUrl,
        model: a.model.trim() ? a.model : (preset?.model ?? a.model),
      }
      : a)
    setModels([])
    setModelsStatus(null)
    setModelCustom(true)
    setModelQuery('')
  }

  // the base URL is the source of truth: recognising it switches the preset
  // (and fills a model when none was chosen) instead of silently keeping
  // "Custom" with a wire format that may not match the endpoint
  const onBaseUrlChange = (value: string) => {
    setAi(a => {
      if (!a) return a
      const match = matchBaseUrlOption(value, a.presets.baseUrls)
      if (!match?.preset) return { ...a, baseUrl: value }
      const preset = a.presets.providers.find(p => p.id === match.preset)
      return {
        ...a,
        baseUrl: value,
        provider: match.preset,
        model: a.model.trim() ? a.model : (preset?.model ?? a.model),
      }
    })
    setModels([])
    setModelsStatus(null)
    setModelCustom(true)
  }

  const loadModels = async () => {
    if (!ai) return
    setModelsLoading(true)
    setModelsStatus(null)
    try {
      // list for the DRAFT the reader is typing — without persisting it.
      // (This used to save the whole config first, so a half-typed key or
      // model silently became the saved config.)
      const res = await listAiModelsDraft({
        provider: ai.provider,
        baseUrl: ai.baseUrl,
        model: ai.model,
        ...(ai.apiKey ? { apiKey: ai.apiKey } : {}),
      })
      setModels(res.models)
      setModelsStatus(res.models.length
        ? `${res.models.length} models loaded`
        : 'No models returned — type one manually.')
      if (ai.model && res.models.includes(ai.model)) setModelCustom(false)
      else setModelCustom(true)
    } catch (err) {
      console.warn('Failed to load models', err)
      setModels([])
      setModelsStatus(`Could not load models: ${err instanceof Error ? err.message : 'unknown error'}`)
      setModelCustom(true)
    } finally {
      setModelsLoading(false)
    }
  }

  const saveAi = async () => {
    if (!ai) return
    setAiSaving(true)
    setAiStatus(null)
    try {
      const res = await saveAiConfig({
        provider: ai.provider,
        baseUrl: ai.baseUrl,
        model: ai.model,
        promptId: ai.promptId,
        promptCustom: ai.promptCustom,
        translatePromptId: ai.translatePromptId,
        translatePromptCustom: ai.translatePromptCustom,
        chatPromptCustom: ai.chatPromptCustom,
        summaryPromptCustom: ai.summaryPromptCustom,
        webSearch: ai.webSearch,
        ...(ai.apiKey ? { apiKey: ai.apiKey } : {}),
      })
      setAi(a => a ? {
        ...a,
        apiKey: '',
        hasKey: res.hasKey,
        keyHint: res.keyHint,
        // echo back what the server actually stored — the base URL comes back
        // canonicalised (`api.deepseek.com` → `https://api.deepseek.com/v1`)
        baseUrl: res.baseUrl,
        provider: res.provider,
        model: res.model,
        taskModels: res.taskModels ?? a.taskModels,
        capabilityOverrides: res.capabilityOverrides ?? a.capabilityOverrides,
      } : a)
      // saving provider/key/model IS the moment to verify the connection —
      // no separate "test" click required; the model list rides along
      if (res.hasKey && res.baseUrl) {
        setAiStatus('Saved — checking connection…')
        setAiTesting(true)
        try {
          let model = res.model.trim()
          // no model chosen yet: ask the provider what it offers and take the
          // first plausible chat model, so base URL + key alone is enough
          if (!model) {
            const listed = await listAiModels().then(r => r.models).catch(() => [] as string[])
            if (listed.length) setModels(listed)
            const picked = pickChatModel(listed)
            if (picked) {
              model = picked
              setAi(a => a ? { ...a, model: picked } : a)
              await saveAiConfig({ model: picked })
            }
          }
          if (!model) {
            setAiStatus('Saved ✓ — no model selected yet. Fetch models above and pick one.')
          } else {
            const test = await aiTest()
            if (test.ok) {
              if (test.models?.length) setModels(test.models)
              setAiStatus(`Saved ✓ — connected to ${model}${test.models?.length ? ` · ${test.models.length} models available` : ''}`)
            } else {
              setAiStatus(`Saved, but the connection failed: ${test.message}`)
            }
          }
        } catch (err) {
          setAiStatus(`Saved, but the connection failed: ${serverErrorMessage(err, 'could not reach the provider')}`)
        } finally {
          setAiTesting(false)
        }
      } else {
        setAiStatus('Saved ✓')
      }
    } catch (err) {
      setAiStatus(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setAiSaving(false)
    }
  }

  const saveTaskModel = (task: AiTaskKind, model: string) => {
    if (!ai) return
    const previous = { ...(ai.taskModels ?? {}) }
    const next = { ...previous }
    if (model) next[task] = model
    else delete next[task]
    const version = ++taskModelVersionRef.current
    setAi(a => a ? { ...a, taskModels: next } : a)

    const operation = taskModelSaveRef.current.then(async () => {
      try {
        const res = await saveAiConfig({
          taskModels: { [task]: model || null },
        })
        if (version === taskModelVersionRef.current) {
          setAi(a => a ? { ...a, taskModels: res.taskModels ?? next } : a)
        }
      } catch (err) {
        if (version === taskModelVersionRef.current) {
          setAi(a => a ? { ...a, taskModels: previous } : a)
        }
        setAiStatus(err instanceof Error ? `Could not save the model: ${err.message}` : 'Could not save the model')
      }
    })
    taskModelSaveRef.current = operation.catch(() => {})
  }

  const saveToolSupport = (value: 'auto' | AiToolSupport) => {
    if (!ai?.model.trim()) return
    const key = ai.model.trim().toLowerCase()
    const previous = { ...(ai.capabilityOverrides ?? {}) }
    const next = { ...previous }
    const current = next[key]
    if (value === 'auto') {
      if (current) {
        const { toolSupport: _toolSupport, ...rest } = current
        if (Object.keys(rest).length) next[key] = rest
        else delete next[key]
      }
    } else {
      next[key] = { ...(current ?? {}), toolSupport: value }
    }
    setAi(a => a ? { ...a, capabilityOverrides: next } : a)
    void saveAiConfig({
      capabilityOverrides: {
        [key]: value === 'auto' ? { toolSupport: null } : { toolSupport: value },
      },
    }).then(res => {
      setAi(a => a ? { ...a, capabilityOverrides: res.capabilityOverrides ?? next } : a)
      setAiStatus('Tool capability saved ✓')
    }).catch(err => {
      setAi(a => a ? { ...a, capabilityOverrides: previous } : a)
      setAiStatus(err instanceof Error ? `Could not save tool capability: ${err.message}` : 'Could not save tool capability')
    })
  }

  /** the thinking budget is off unless the model is known to think out loud —
   *  a reader whose gateway does something unusual can override that */
  const saveReasoning = (value: 'auto' | 'on' | 'off') => {
    if (!ai?.model.trim()) return
    const key = ai.model.trim().toLowerCase()
    const previous = { ...(ai.capabilityOverrides ?? {}) }
    const next = { ...previous }
    const current = next[key]
    if (value === 'auto') {
      if (current) {
        const { reasoning: _reasoning, ...rest } = current
        if (Object.keys(rest).length) next[key] = rest
        else delete next[key]
      }
    } else {
      next[key] = { ...(current ?? {}), reasoning: value === 'on' }
    }
    setAi(a => a ? { ...a, capabilityOverrides: next } : a)
    void saveAiConfig({
      capabilityOverrides: {
        [key]: value === 'auto' ? { reasoning: null } : { reasoning: value === 'on' },
      },
    }).then(res => {
      setAi(a => a ? { ...a, capabilityOverrides: res.capabilityOverrides ?? next } : a)
      setAiStatus('Thinking budget setting saved ✓')
    }).catch(err => {
      setAi(a => a ? { ...a, capabilityOverrides: previous } : a)
      setAiStatus(err instanceof Error ? `Could not save the thinking budget: ${err.message}` : 'Could not save the thinking budget')
    })
  }

  const savePromptChoice = (kind: 'lookup' | 'translate', id: string) => {    if (!ai) return
    const key = kind === 'lookup' ? 'promptId' : 'translatePromptId'
    const previous = ai[key]
    setAi(a => a ? { ...a, [key]: id } : a)
    setAiStatus('Saving prompt…')
    void saveAiConfig(kind === 'lookup' ? { promptId: id } : { translatePromptId: id })
      .then(() => setAiStatus('Prompt saved ✓'))
      .catch(err => {
        setAi(a => a ? { ...a, [key]: previous } : a)
        setAiStatus(err instanceof Error ? `Could not save prompt: ${err.message}` : 'Could not save prompt — try Save.')
      })
  }

  const testAi = async () => {
    setAiTesting(true)
    setAiStatus(null)
    try {
      const res = await aiTest()
      setAiStatus(res.ok ? `Connected ✓ — ${res.message}` : `Test failed: ${res.message}`)
    } catch (err) {
      setAiStatus(err instanceof Error ? `Test failed: ${err.message}` : 'Test failed')
    } finally {
      setAiTesting(false)
    }
  }

  const removeKey = async () => {
    if (!ai) return
    setAiSaving(true)
    setAiStatus(null)
    try {
      await saveAiConfig({ clearKey: true })
      setAi(a => a ? { ...a, apiKey: '', hasKey: false, keyHint: null } : a)
      setModels([])
      setModelCustom(true)
      setAiStatus('API key removed.')
    } catch (err) {
      setAiStatus(err instanceof Error ? err.message : 'Failed to remove key')
    } finally {
      setAiSaving(false)
    }
  }

  const handleEscape = useCallback(() => {
    if (isMobile && !mobileMenu) setMobileMenu(true)
    else onClose()
  }, [isMobile, mobileMenu, onClose])

  // on mobile the BottomSheet owns Escape (it receives onEscape); this
  // listener would otherwise fire too and close the whole drawer at once
  useEffect(() => {
    if (isMobile) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleEscape()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isMobile, handleEscape])

  const renderCategoryContent = (activeTab: SettingsCategory) => {
    switch (activeTab) {
      case 'typography':
        return (
          <>
            <section className="settings-group">
              <h4>Font family</h4>
              <select
                value={settings.fontFamily}
                onChange={e => onChange({ fontFamily: e.target.value })}
              >
                {allFonts.map(o => (
                  <option key={o.value} value={o.value} style={{ fontFamily: o.value }}>
                    {o.name}
                  </option>
                ))}
              </select>
              <Stepper
                label="Font size (px)"
                value={settings.fontSize}
                min={4} max={200} step={1}
                onChange={v => onChange({ fontSize: v })}
              />
              <Slider
                label="Line height"
                value={settings.lineHeight}
                min={1.2} max={2.2} step={0.05}
                format={v => v.toFixed(2)}
                onChange={v => onChange({ lineHeight: v })}
              />
            </section>

            <section className="settings-group">
              <h4>Paragraph & Spacing</h4>
              <Slider
                label="Word spacing"
                value={settings.wordSpacing}
                min={-4} max={8} step={0.5}
                format={v => `${v > 0 ? '+' : ''}${v.toFixed(1)}px`}
                onChange={v => onChange({ wordSpacing: v })}
              />
              <Slider
                label="Letter spacing"
                value={settings.letterSpacing}
                min={-2} max={4} step={0.5}
                format={v => `${v > 0 ? '+' : ''}${v.toFixed(1)}px`}
                onChange={v => onChange({ letterSpacing: v })}
              />
              <Slider
                label="Text indent"
                value={settings.textIndent}
                min={-2} max={4} step={1}
                format={v => `${v}em`}
                onChange={v => onChange({ textIndent: v })}
              />
              <Slider
                label="Paragraph spacing"
                value={settings.paragraphMargin}
                min={0} max={4} step={0.1}
                format={v => `${v.toFixed(1)}em`}
                onChange={v => onChange({ paragraphMargin: v })}
              />
              <div className="settings-toggle-row">
                <span>Full justification</span>
                <div className="segmented proof-seg">
                  <button className={settings.fullJustification ? 'active' : ''}
                    onClick={() => onChange({ fullJustification: true })}>On</button>
                  <button className={!settings.fullJustification ? 'active' : ''}
                    onClick={() => onChange({ fullJustification: false })}>Off</button>
                </div>
              </div>
              <div className="settings-toggle-row">
                <span>Hyphenation</span>
                <div className="segmented proof-seg">
                  <button className={settings.hyphenation ? 'active' : ''}
                    onClick={() => onChange({ hyphenation: true })}>On</button>
                  <button className={!settings.hyphenation ? 'active' : ''}
                    onClick={() => onChange({ hyphenation: false })}>Off</button>
                </div>
              </div>
            </section>

            <section className="settings-group">
              <h4 className="group-sub">Custom fonts</h4>
              <input
                ref={fontInputRef}
                type="file"
                accept=".ttf,.otf,.woff,.woff2"
                hidden
                onChange={e => {
                  const f = e.target.files?.[0]
                  if (f) {
                    onUploadFont(f)
                    if (!fonts.length) onChange({ fontFamily: `"${f.name.replace(/\.[^.]+$/, '').replace(/["\\]/g, ' ')}", serif` })
                  }
                  e.target.value = ''
                }}
              />
              <button className="btn ghost" onClick={() => fontInputRef.current?.click()}>
                Upload font…
              </button>
              {fonts.length === 0 ? (
                <p className="theme-note">
                  Upload TTF, OTF, WOFF or WOFF2 files. They appear in the font list above.
                </p>
              ) : (
                <ul className="font-list">
                  {fonts.map(f => (
                    <li key={f.id} className="font-item">
                      <span className="font-name" style={{ fontFamily: `"${f.name.replace(/["\\]/g, ' ')}", serif` }} title={f.name}>{f.name}</span>
                      <button
                        className="book-action row-action book-action-danger"
                        title="Delete font"
                        aria-label="Delete font"
                        onClick={() => onDeleteFont(f.id)}
                      ><Trash2 size={13} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {onResetBook && (
              <button className="btn ghost small danger-btn" onClick={() => { onResetBook(); onClose() }}>
                Reset this book's settings
              </button>
            )}
          </>
        )

      case 'layout':
        return (
          <>
            <section className="settings-group">
              <h4>Flow</h4>
              <div className="segmented">
                {(['paginated', 'scrolled'] as const).map(value => (
                  <button key={value}
                    className={settings.flow === value ? 'active' : ''}
                    onClick={() => onChange({ flow: value })}
                  >
                    {value === 'paginated' ? 'Paginated' : 'Scrolled'}
                  </button>
                ))}
              </div>
            </section>

            <section className="settings-group">
              <h4>Page turn animation</h4>
              <div className="segmented">
                {([['none', 'Off'], ['slide', 'Slide'], ['curl', 'Page curl'],
                  ['flip', 'Flip'], ['fade', 'Fade']] as
                  [ReaderSettings['pageTurnAnimation'], string][]).map(([value, label]) => (
                  <button key={value}
                    className={settings.pageTurnAnimation === value ? 'active' : ''}
                    onClick={() => onChange({ pageTurnAnimation: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Slide glides the page over the next one; Page curl peels it away like a real page; Flip swings it around the spine; Fade cross-fades quietly.
              </p>
            </section>

            <section className="settings-group">
              <h4>Columns & Dimensions</h4>
              <div className="settings-toggle-row">
                <span>Page layout</span>
                <div className="segmented proof-seg">
                  <button className={settings.maxColumnCount <= 1 ? 'active' : ''}
                    onClick={() => onChange({ maxColumnCount: 1 })}>Single</button>
                  <button className={settings.maxColumnCount >= 2 ? 'active' : ''}
                    onClick={() => onChange({ maxColumnCount: 2 })}>Double</button>
                </div>
              </div>
              <Slider
                label="Maximum column height"
                value={settings.maxBlockSize}
                min={400} max={9999} step={50}
                format={v => `${v}px`}
                onChange={v => onChange({ maxBlockSize: v })}
              />
              <Slider
                label="Content zoom"
                value={settings.zoom}
                min={50} max={200} step={5}
                format={v => `${v}%`}
                onChange={v => onChange({ zoom: v })}
              />
              <Slider
                label="Page width"
                value={settings.pageWidth}
                min={420} max={1100} step={20}
                format={v => `${v}px`}
                onChange={v => onChange({ pageWidth: v })}
              />
              <Slider
                label="Column gap"
                value={settings.gap}
                min={0.8} max={8} step={0.1}
                format={v => `${v.toFixed(1)}%`}
                onChange={v => onChange({ gap: v })}
              />
            </section>

            <section className="settings-group">
              <h4>Page margins</h4>
              <Slider label="Top" value={settings.pageMarginTop}
                min={0} max={144} step={4} format={v => `${v}px`}
                onChange={v => onChange({ pageMarginTop: v })} />
              <Slider label="Bottom" value={settings.pageMarginBottom}
                min={0} max={144} step={4} format={v => `${v}px`}
                onChange={v => onChange({ pageMarginBottom: v })} />
              <Slider label="Left" value={settings.pageMarginLeft}
                min={0} max={144} step={4} format={v => `${v}px`}
                onChange={v => onChange({ pageMarginLeft: v })} />
              <Slider label="Right" value={settings.pageMarginRight}
                min={0} max={144} step={4} format={v => `${v}px`}
                onChange={v => onChange({ pageMarginRight: v })} />
            </section>

            {onResetBook && (
              <button className="btn ghost small danger-btn" onClick={() => { onResetBook(); onClose() }}>
                Reset this book's settings
              </button>
            )}
          </>
        )

      case 'theme': {
        const selectedTheme = themeByName(settings.theme, settings.customThemes)
        const selectedBase = isDark ? selectedTheme.dark : selectedTheme.light
        const previewOpacity = Math.max(0.05, Math.min(1, settings.textureOpacity))
        const previewScale = Math.round(512 * Math.max(0.5, Math.min(2.5, settings.textureScale)))
        const previewVeil = (1 - previewOpacity).toFixed(2)
        const previewInk = isDark ? '0, 0, 0' : '255, 255, 255'
        const previewDepth = Math.max(0, Math.min(0.7, settings.pageDepth))
        const materialStyle = (texture: string, bg: string, fg: string) => ({
          backgroundColor: bg,
          backgroundImage: texture === 'none' ? undefined : `linear-gradient(rgba(${previewInk}, ${previewVeil}), rgba(${previewInk}, ${previewVeil})), url("/textures/${texture}.svg")`,
          backgroundRepeat: texture === 'none' ? undefined : 'no-repeat, repeat',
          backgroundSize: texture === 'none' ? undefined : `cover, ${previewScale}px ${previewScale}px`,
          backgroundBlendMode: texture === 'none' ? undefined : 'normal, soft-light',
          boxShadow: previewDepth ? `0 2px 5px rgba(0, 0, 0, ${(previewDepth * 0.2).toFixed(3)}), 0 10px 24px rgba(0, 0, 0, ${(previewDepth * 0.22).toFixed(3)})` : undefined,
          color: fg,
        })
        const previewStyle = materialStyle(settings.texture, selectedBase.bg, selectedBase.fg)
        return (
          <>
            <section className="settings-group">
              <div className="theme-studio-heading">
                <div>
                  <span className="theme-kicker">Reading surface</span>
                  <h4>Shape your page</h4>
                  <p>Pick a color and paper surface. The sample below updates as you make changes.</p>
                </div>
                <div className="theme-studio-current" style={{ borderColor: selectedBase.primary }}>
                  <span style={{ background: selectedBase.primary }} />
                  <span>{selectedTheme.label}</span>
                </div>
              </div>
              <div className="theme-preview-stage">
                <div className="theme-live-book" style={previewStyle}>
                  <div className="theme-live-page theme-live-page-left">
                    <div className="theme-live-preview-top"><span>CHAPTER III</span><span>—</span></div>
                    <h3>The shape of a quiet evening</h3>
                    <p>The light fell softly across the page. Outside, the last rain moved through the trees and left the air clear.</p>
                    <p>She opened the book again, found her place, and continued.</p>
                    <span className="theme-page-number">42</span>
                  </div>
                  <div className="theme-live-page theme-live-page-right">
                    <p>Some stories ask for bright, open paper. Others feel at home in a warmer, softer light. The page should settle behind the words and let the reading lead.</p>
                    <p>Fine grain gives the surface a little life, without competing with the type or making the lines harder to follow.</p>
                    <span className="theme-page-number">43</span>
                  </div>
                </div>
              </div>
            </section>

            <section className="settings-group">
              <h4>Ready-made styles</h4>
              <div className="theme-preset-grid">
                {READING_PRESETS.map(preset => {
                  const theme = themeByName(preset.theme, settings.customThemes)
                  const base = isDark ? theme.dark : theme.light
                  const active = settings.theme === preset.theme
                    && settings.texture === preset.texture
                    && Math.abs(settings.textureOpacity - preset.textureOpacity) < 0.01
                    && Math.abs(settings.textureScale - preset.textureScale) < 0.01
                    && Math.abs(settings.pageDepth - preset.pageDepth) < 0.01
                  return (
                    <button
                      key={preset.id}
                      className={`theme-preset-card${active ? ' active' : ''}`}
                      onClick={() => onChange({
                        theme: preset.theme,
                        texture: preset.texture,
                        textureOpacity: preset.textureOpacity,
                        textureScale: preset.textureScale,
                        pageDepth: preset.pageDepth,
                        ...(preset.mode ? { themeMode: preset.mode } : {}),
                      })}
                      title={preset.description}
                    >
                      <span className="theme-preset-surface" style={materialStyle(preset.texture, base.bg, base.fg)}>
                        <b>Aa</b><i style={{ background: base.primary }} />
                      </span>
                      <span className="theme-preset-copy"><strong>{preset.label}</strong><small>{preset.description}</small></span>
                    </button>
                  )
                })}
              </div>
              <p className="theme-note">
                Presets only change the page appearance. Your font, layout, reading progress, and accessibility settings stay untouched.
              </p>
            </section>

            <section className="settings-group">
              <h4>Brightness mode</h4>
              <div className="segmented">
                {(['light', 'dark', 'auto'] as ThemeMode[]).map(mode => (
                  <button key={mode}
                    className={settings.themeMode === mode ? 'active' : ''}
                    onClick={() => onChange({ themeMode: mode })}
                  >
                    {mode === 'auto' ? 'Auto' : mode[0].toUpperCase() + mode.slice(1)}
                  </button>
                ))}
              </div>
            </section>

            <section className="settings-group">
              <h4>Color palette</h4>
              <div className="theme-color-grid">
                {themes.map(t => {
                  const base = isDark ? t.dark : t.light
                  return (
                    <button key={t.name}
                      className={`theme-color-card${settings.theme === t.name ? ' active' : ''}`}
                      onClick={() => onChange({ theme: t.name })}
                      title={`Switch to ${t.label} theme`}
                    >
                      <span className="theme-color-preview" style={{ background: base.bg, color: base.fg, borderColor: base.primary }}>
                        <b>Aa</b><i style={{ background: base.primary }} /><i style={{ background: base.fg }} />
                      </span>
                      <span className="theme-color-name">{t.label}{settings.theme === t.name && <Check size={13} />}</span>
                    </button>
                  )
                })}
              </div>
              <p className="theme-note">
                This controls the reader page and the library chrome. Auto follows your system brightness preference.
              </p>
            </section>

            <section className="settings-group">
              <h4>Custom themes</h4>
              {settings.customThemes.length > 0 && (
                <ul className="custom-theme-list">
                  {settings.customThemes.map(c => (
                    <li key={c.name}
                      className={`custom-theme-item${settings.theme === c.name ? ' active' : ''}`}>
                      <button
                        className="custom-theme-main"
                        onClick={() => onChange({ theme: c.name })}
                        title={`Apply ${c.label}`}
                      >
                        <span className="custom-theme-dots">
                          <span style={{ background: c.colors.light.bg }} title="Light background" />
                          <span style={{ background: c.colors.dark.bg }} title="Dark background" />
                          <span className="dot-primary" style={{ background: c.colors.light.primary }} title="Accent" />
                        </span>
                        <span className="custom-theme-name">{c.label}</span>
                        {settings.theme === c.name && (
                          <span className="custom-theme-check"><Check size={12} /></span>
                        )}
                      </button>
                      <button className="book-action row-action" title="Edit theme" aria-label={`Edit ${c.label}`}
                        onClick={() => setCustomDraft(c)}>
                        <Pencil size={13} />
                      </button>
                      <button className="book-action row-action book-action-danger" title="Delete theme" aria-label={`Delete ${c.label}`}
                        onClick={() => removeCustomTheme(c.name)}>
                        <Trash2 size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {customDraft ? (
                <div className="custom-theme-editor">
                  <input
                    className="custom-theme-name-input"
                    value={customDraft.label}
                    placeholder="Theme name"
                    onChange={e => setCustomDraft(prev => prev && ({ ...prev, label: e.target.value, name: e.target.value.trim() }))}
                  />
                  {(['light', 'dark'] as const).map(mode => (
                    <div className="custom-color-row" key={mode}>
                      <span className="custom-color-mode">{mode[0].toUpperCase() + mode.slice(1)}</span>
                      {(['bg', 'fg', 'primary'] as const).map(key => (
                        <label key={key} className="custom-color-field">
                          <span>{key === 'bg' ? 'bg' : key === 'fg' ? 'text' : 'accent'}</span>
                          <input
                            type="color"
                            value={customDraft ? customColor(customDraft, mode, key) : '#000000'}
                            onChange={e => setCustomColor(mode, key, e.target.value)}
                          />
                        </label>
                      ))}
                    </div>
                  ))}
                  {themeNames.includes(customDraft.name.trim()) && (
                    <p className="proof-error">Name conflicts with a built-in theme.</p>
                  )}
                  <div className="custom-theme-actions">
                    <button className="btn ghost small" onClick={() => setCustomDraft(null)}>Cancel</button>
                    <button className="btn primary small"
                      disabled={!customDraft?.name.trim()}
                      title={customDraft?.name.trim() ? undefined : 'Enter a theme name first'}
                      onClick={saveCustomTheme}>Save theme</button>
                  </div>
                </div>
              ) : (
                <button className="btn ghost small" onClick={() => setCustomDraft({
                  name: '',
                  label: '',
                  colors: {
                    light: { bg: '#f7f4ee', fg: '#3a342c', primary: '#8a6d3b' },
                    dark: { bg: '#1c1a18', fg: '#d9d2c8', primary: '#c9a14d' },
                  },
                })}>
                  <Plus size={13} /> New theme
                </button>
              )}
            </section>

            <section className="settings-group">
              <div className="theme-section-heading">
                <div>
                  <h4>Page material</h4>
                  <p>These materials are layered into the actual reading page, not just the settings preview.</p>
                </div>
                {settings.texture !== 'none' && <span className="theme-material-status">{TEXTURE_PRESETS.find(t => t.id === settings.texture)?.name}</span>}
              </div>
              <div className="theme-material-grid">
                {TEXTURE_PRESETS.map(texture => (
                  <button
                    key={texture.id}
                    className={`theme-material-card${settings.texture === texture.id ? ' active' : ''}`}
                    onClick={() => onChange({ texture: texture.id })}
                    title={`Use ${texture.name.toLowerCase()} page material`}
                  >
                    <span className="theme-material-surface" style={materialStyle(texture.id, selectedBase.bg, selectedBase.fg)}>
                      {texture.id === 'none' ? 'Plain' : 'Aa'}
                    </span>
                    <span>{texture.name}</span>
                  </button>
                ))}
              </div>
              {settings.texture !== 'none' && (
                <>
                  <Slider label="Material visibility" value={Math.round(settings.textureOpacity * 100)}
                    min={10} max={100} step={5}
                    format={v => `${v}%`}
                    onChange={v => onChange({ textureOpacity: v / 100 })} />
                  <Slider label="Texture scale" value={Math.round(settings.textureScale * 100)}
                    min={50} max={250} step={10}
                    format={v => `${v}%`}
                    onChange={v => onChange({ textureScale: v / 100 })} />
                  <Slider label="Page lift" value={Math.round(settings.pageDepth * 100)}
                    min={0} max={70} step={5}
                    format={v => `${v}%`}
                    onChange={v => onChange({ pageDepth: v / 100 })} />
                </>
              )}
              <p className="theme-note">
                Material visibility controls grain strength. Scale changes the fiber size; page depth adds only a soft page shadow, never a dark edge vignette.
              </p>
            </section>
          </>
        )
      }

      case 'library':
        return (
          <>
            <section className="settings-group">
              <h4>Enhanced library view</h4>
              <div className="segmented">
                {([[false, 'Classic'], [true, 'Enhanced']] as [boolean, string][]).map(([value, label]) => (
                  <button
                    key={label}
                    className={enhancedLibrary === value ? 'active' : ''}
                    onClick={() => setEnhancedLibrary(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                <strong>Enhanced</strong> turns the home page into a real library:
                a continue-reading hero and warm shelf rows for what you are
                reading, what is new, and your series — covers standing on the
                shelf with reading progress underneath. <strong>Classic</strong> is
                the grid/list you know; search, selection and group drill-downs
                always use the classic view.
              </p>
            </section>
          </>
        )
      case 'reading':
        return (
          <>
            <section className="settings-group">
              <h4>Focus mode</h4>
              <div className="segmented">
                {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                  <button key={String(value)}
                    className={settings.focusMode === value ? 'active' : ''}
                    onClick={() => onChange({ focusMode: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Hides the header, footer, and controls so nothing distracts from reading. Move mouse to screen edges or tap to reveal them.
              </p>
            </section>

            <section className="settings-group">
              <h4>Keep screen on</h4>
              <div className="segmented">
                {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                  <button key={String(value)}
                    className={settings.keepScreenOn === value ? 'active' : ''}
                    onClick={() => onChange({ keepScreenOn: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Prevents the screen from dimming or locking while you read (uses the browser wake lock API).
              </p>
            </section>

            <section className="settings-group">
              <h4>Brightness</h4>
              <Slider label="Desk lamp dimmer" value={settings.brightness}
                min={0.2} max={1} step={0.05}
                format={v => `${Math.round(v * 100)}%`}
                onChange={v => onChange({ brightness: v })} />
            </section>

            <section className="settings-group">
              <h4>Standby sleep timer</h4>
              <div className="segmented">
                {([[0, 'Off'], [15, '15m'], [30, '30m'], [60, '60m']] as [number, string][]).map(([value, label]) => (
                  <button key={value}
                    className={settings.standbyMinutes === value ? 'active' : ''}
                    onClick={() => onChange({ standbyMinutes: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Reading pauses automatically after the chosen idle time; tapping the page restarts the timer.
              </p>
            </section>

            <section className="settings-group">
              <h4>Open last book on launch</h4>
              <div className="segmented">
                {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                  <button key={String(value)}
                    className={settings.resumeLastBook === value ? 'active' : ''}
                    onClick={() => onChange({ resumeLastBook: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Continues straight into your most recently read book when opening zreader.
              </p>
            </section>

          </>
        )

      case 'gestures':
        return (
          <>
            <section className="settings-group">
              <h4>Auto-scroll speed</h4>
              <Slider
                label="Speed"
                value={settings.autoScrollSpeed}
                min={25} max={500} step={10}
                format={v => `${v}%`}
                onChange={v => onChange({ autoScrollSpeed: v })}
              />
            </section>

            {isMobile ? (
              <section className="settings-group">
                <h4>Page gestures</h4>
                <p className="theme-note">
                  On phones, tapping the book shows or hides controls, and page turning is driven from the Progress panel or edge swipes so small screens never flip pages accidentally.
                </p>
              </section>
            ) : (
              <section className="settings-group">
                <h4>Tap zones</h4>
                <div className="segmented">
                  {([['off', 'Off'], ['sides', 'Sides'], ['grid', '9-grid']] as [TapZoneMode, string][]).map(([value, label]) => (
                    <button key={value}
                      className={settings.tapZones === value ? 'active' : ''}
                      onClick={() => onChange({ tapZones: value })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className={`tapzone-diagram tapzone-${settings.tapZones}`}>
                  {settings.tapZones === 'off' && <div className="tapzone-cell off">Tap to turn pages is off</div>}
                  {settings.tapZones === 'sides' && (
                    <>
                      <div className="tapzone-cell prev">◀ prev</div>
                      <div className="tapzone-cell menu">menu</div>
                      <div className="tapzone-cell next">next ▶</div>
                    </>
                  )}
                  {settings.tapZones === 'grid' && (
                    <>
                      <div className="tapzone-cell prev">◀</div>
                      <div className="tapzone-cell toc">TOC</div>
                      <div className="tapzone-cell next">▶</div>
                      <div className="tapzone-cell prev">◀</div>
                      <div className="tapzone-cell menu">menu</div>
                      <div className="tapzone-cell next">▶</div>
                      <div className="tapzone-cell prev">◀</div>
                      <div className="tapzone-cell settings">Aa</div>
                      <div className="tapzone-cell next">▶</div>
                    </>
                  )}
                </div>
              </section>
            )}
          </>
        )

      case 'progress':
        return (
          <>
            <section className="settings-group">
              <h4>Sticky progress bar</h4>
              <div className="segmented">
                {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                  <button key={String(value)}
                    className={settings.showStickyProgressBar === value ? 'active' : ''}
                    onClick={() => onChange({ showStickyProgressBar: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Displays the thin progress bar with chapter tick markers at the bottom of the page. Click or tap anywhere on it to seek.
              </p>
            </section>

            <section className="settings-group">
              <h4>Time estimates</h4>
              <div className="segmented">
                {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                  <button key={String(value)}
                    className={settings.showRemainingTime === value ? 'active' : ''}
                    onClick={() => onChange({ showRemainingTime: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                Calculates and shows approximate reading time remaining for the current chapter and entire book.
              </p>
            </section>
          </>
        )

      case 'annotations':
        return (
          <>
            <section className="settings-group">
              <h4>Highlight colors</h4>
              <p className="theme-note">
                Rename or recolor the palette, add custom colors, and set opacity.
              </p>
              <div className="highlight-colors-editor">
                {HIGHLIGHT_COLOR_LIST.map(id => (
                  <div key={id} className="highlight-color-row">
                    <span className="highlight-color-swatch" style={{ background: highlightColorHex(id) }} />
                    <span className="highlight-color-name">{id}</span>
                  </div>
                ))}
                {settings.customHighlightColors.map((c, i) => (
                  <div key={`${c.hex}-${i}`} className="highlight-color-row custom">
                    <input
                      type="color"
                      value={c.hex}
                      onChange={e => {
                        const next = [...settings.customHighlightColors]
                        next[i] = { ...c, hex: e.target.value }
                        onChange({ customHighlightColors: next })
                      }}
                      aria-label={`Color ${c.label}`}
                    />
                    <input
                      className="highlight-color-label-input"
                      value={c.label}
                      maxLength={20}
                      placeholder="label"
                      onChange={e => {
                        const next = [...settings.customHighlightColors]
                        next[i] = { ...c, label: e.target.value }
                        onChange({ customHighlightColors: next })
                      }}
                    />
                    <button className="highlight-color-remove" title="Remove color"
                      onClick={() => onChange({ customHighlightColors: settings.customHighlightColors.filter((_, j) => j !== i) })}>
                      <X size={13} />
                    </button>
                  </div>
                ))}
                {settings.customHighlightColors.length < 10 && (
                  <button className="chip" onClick={() => onChange({
                    customHighlightColors: [...settings.customHighlightColors, { hex: '#f06292', label: `Custom ${settings.customHighlightColors.length + 1}` }],
                  })}>
                    <Plus size={12} /> Add color
                  </button>
                )}
              </div>
              <Slider label="Highlight opacity" value={Math.round(settings.highlightOpacity * 100)}
                min={10} max={100} step={5}
                format={v => `${v}%`}
                onChange={v => onChange({ highlightOpacity: v / 100 })} />
            </section>

            <section className="settings-group">
              <h4>Selection toolbar tools</h4>
              <p className="theme-note">Choose which tools appear in the toolbar when you select text.</p>
              <div className="annotation-tools-editor">
                {ALL_ANNOTATION_TOOLS.map(t => (
                  <button key={t.id}
                    className={`chip${settings.annotationTools.includes(t.id) ? ' active' : ''}`}
                    onClick={() => {
                      const on = settings.annotationTools.includes(t.id)
                      onChange({
                        annotationTools: on
                          ? settings.annotationTools.filter(x => x !== t.id)
                          : [...settings.annotationTools, t.id],
                      })
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </section>
          </>
        )

      case 'tts':
        return (
          <>
            <section className="settings-group">
              <h4>Speech rate</h4>
              <Slider
                label="Speed"
                value={settings.ttsRate}
                min={50} max={200} step={5}
                format={v => `${v}%`}
                onChange={v => onChange({ ttsRate: v })}
              />
              <p className="theme-note">
                Microsoft Edge neural text-to-speech rate with natural prosody.
              </p>
            </section>

            <section className="settings-group">
              <h4>Natural breathing pauses</h4>
              <Slider
                label="Sentence pause"
                value={settings.ttsSentenceGap ?? 0.15}
                min={0} max={1} step={0.05}
                format={v => `${v.toFixed(2)}s`}
                onChange={v => onChange({ ttsSentenceGap: v })}
              />
              <Slider
                label="Paragraph pause"
                value={settings.ttsParagraphGap ?? 0.3}
                min={0} max={2} step={0.1}
                format={v => `${v.toFixed(1)}s`}
                onChange={v => onChange({ ttsParagraphGap: v })}
              />
              <p className="theme-note">
                Adds brief natural pauses between spoken sentences and paragraphs to simulate realistic human storytelling rhythm.
              </p>
            </section>
          </>
        )

      case 'atmosphere':
        return (
          <>
            <section className="settings-group">
              <h4>Reading atmosphere</h4>
              <p className="theme-note">
                Background music and a subtle theme tint follow the mood of the chapter you're reading (classified per chapter and cached locally).
              </p>
              <div className="segmented">
                {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                  <button key={String(value)}
                    className={settings.atmosphereOn === value ? 'active' : ''}
                    onClick={() => onChange({ atmosphereOn: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </section>

            {settings.atmosphereOn && (
              <>
                <section className="settings-group">
                  <h4>Background music</h4>
                  <div className="segmented">
                    {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                      <button key={String(value)}
                        className={settings.atmosphereMusic === value ? 'active' : ''}
                        onClick={() => onChange({ atmosphereMusic: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <Slider label="Music volume" value={Math.round(settings.atmosphereVolume * 100)}
                    min={5} max={100} step={5}
                    format={v => `${v}%`}
                    onChange={v => onChange({ atmosphereVolume: v / 100 })} />
                  <p className="theme-note">
                    Mood-matched Creative Commons instrumental tracks streamed without voice or lyric interference.
                  </p>
                </section>

                <section className="settings-group">
                  <h4>Visual ambience</h4>
                  <div className="segmented">
                    {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                      <button key={String(value)}
                        className={settings.atmosphereVisual === value ? 'active' : ''}
                        onClick={() => onChange({ atmosphereVisual: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <Slider label="Visual intensity" value={Math.round(settings.atmosphereVisualStrength * 100)}
                    min={10} max={100} step={5}
                    format={v => `${v}%`}
                    onChange={v => onChange({ atmosphereVisualStrength: v / 100 })} />
                  <p className="theme-note">
                    Subtle particles drawn inside the book pages (calm dust motes, rain, embers, petals) layered behind the text.
                  </p>
                </section>

                <section className="settings-group">
                  <h4>Mood theme tint</h4>
                  <div className="segmented">
                    {([[false, 'Off'], [true, 'On']] as [boolean, string][]).map(([value, label]) => (
                      <button key={String(value)}
                        className={settings.atmosphereTint === value ? 'active' : ''}
                        onClick={() => onChange({ atmosphereTint: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="theme-note">
                    Applies a gentle mood-based hue tint over the active reading page.
                  </p>
                </section>
              </>
            )}
          </>
        )

      case 'ai':
        return (
          <>
            <section className="settings-group ai-health-group">
              <div className="settings-toggle-row">
                <span>AI status</span>
                <div className="ai-health-actions">
                  <button className="btn ghost small" onClick={() => setAiHealthNonce(n => n + 1)} title="Check the AI connection now">Refresh</button>
                </div>
              </div>
              {aiHealthLine ? (
                <p className={`ai-health-line ${aiHealthLine.tone}`} role="status">
                  <span className="ai-health-dot" aria-hidden="true" />
                  {aiHealthLine.text}
                </p>
              ) : (
                <p className="theme-note">Reading the AI status…</p>
              )}
              {aiHealth && (
                <p className="theme-note">
                  {aiHealth.configured.keyHint ? `Key ending ${aiHealth.configured.keyHint} · ` : ''}
                  {aiHealth.configured.baseUrl ?? 'no base URL'} · last success {relTime(aiHealth.lastSuccessAt)}
                </p>
              )}
            </section>
            <section className="settings-group">
              <h4>Reader sidebar</h4>
              <div className="settings-toggle-row">
                <span>Character tracker section</span>
                <div className="segmented proof-seg">
                  <button className={settings.showCharactersSidebar ? 'active' : ''}
                    onClick={() => onChange({ showCharactersSidebar: true })}>On</button>
                  <button className={!settings.showCharactersSidebar ? 'active' : ''}
                    onClick={() => onChange({ showCharactersSidebar: false })}>Off</button>
                </div>
              </div>
              <p className="theme-note">
                Show the Characters section in the reader sidebar. Direct character lookups remain available.
              </p>
              <div className="settings-toggle-row">
                <span>AI assistant section</span>
                <div className="segmented proof-seg">
                  <button className={settings.showAiSidebar ? 'active' : ''}
                    onClick={() => onChange({ showAiSidebar: true })}>On</button>
                  <button className={!settings.showAiSidebar ? 'active' : ''}
                    onClick={() => onChange({ showAiSidebar: false })}>Off</button>
                </div>
              </div>
              <p className="theme-note">
                Show the AI assistant section in the reader sidebar. Selection actions can still open it directly.
              </p>
              <div className="settings-toggle-row">
                <span>Automatic character extraction</span>
                <div className="segmented proof-seg">
                  <button className={settings.aiCharacters ? 'active' : ''}
                    onClick={() => onChange({ aiCharacters: true })}>On</button>
                  <button className={!settings.aiCharacters ? 'active' : ''}
                    onClick={() => onChange({ aiCharacters: false })}>Off</button>
                </div>
              </div>
              <p className="theme-note">
                Builds a spoiler-free list of the book's characters in the background as you read. Off by default;
                manual extraction from the Characters section still works. Extraction pauses automatically if the provider is out of quota.
              </p>

              <h4>Selection lookup engine</h4>
              <div className="segmented">
                {(['dictionary', 'ai'] as const).map(mode => (
                  <button key={mode}
                    className={settings.lookupMode === mode ? 'active' : ''}
                    onClick={() => onChange({ lookupMode: mode })}
                  >
                    {mode === 'dictionary' ? 'Wiktionary' : 'AI lookup'}
                  </button>
                ))}
              </div>
              <p className="theme-note">
                AI lookup sends the selected word and surrounding paragraph to the provider below for context-aware explanations.
              </p>
            </section>

            <section className="settings-group">
              <h4>Translation engine</h4>
              <div className="segmented">
                {(['free', 'ai'] as const).map(engine => (
                  <button key={engine}
                    className={settings.translateEngine === engine ? 'active' : ''}
                    onClick={() => onChange({ translateEngine: engine })}
                  >
                    {engine === 'free' ? 'MyMemory (Free)' : 'AI translation'}
                  </button>
                ))}
              </div>
            </section>

            <section className="settings-group">
              <h4>AI Provider configuration</h4>
              {ai && (
                <div className="ai-config-form">
                  <label className="ai-field">
                    <span>Provider preset</span>
                    <select value={ai.provider} onChange={e => onProviderChange(e.target.value)}>
                      {ai.presets.providers.map(p => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </label>

                  <label className="ai-field">
                    <span>Base URL</span>
                    <select
                      value={baseUrlDetection?.url ?? 'custom'}
                      onChange={e => {
                        if (e.target.value === 'custom') return
                        onBaseUrlChange(e.target.value)
                      }}
                    >
                      {ai.presets.baseUrls.map(b => (
                        <option key={b.url} value={b.url}>{b.label}</option>
                      ))}
                      <option value="custom">Custom URL…</option>
                    </select>
                  </label>

                  <input
                    className="ai-input"
                    value={ai.baseUrl}
                    placeholder="https://api.openai.com/v1 — or just api.deepseek.com"
                    onChange={e => onBaseUrlChange(e.target.value)}
                  />
                  {baseUrlDetection && (
                    <p className="theme-note">
                      Detected <strong>{baseUrlDetection.label}</strong> ·{' '}
                      {baseUrlDetection.type === 'anthropic'
                        ? 'Anthropic-compatible endpoint'
                        : baseUrlDetection.type === 'gemini'
                          ? 'Google Gemini endpoint'
                          : 'OpenAI-compatible endpoint'}
                    </p>
                  )}

                  <div className="ai-model-row">
                    <label className="ai-field" style={{ flex: 1 }}>
                      <span>Model</span>
                      {models.length > 0 && !modelCustom ? (
                        <>
                          <input
                            className="ai-input ai-model-search"
                            placeholder={`Search ${models.length} models…`}
                            value={modelQuery}
                            onChange={e => setModelQuery(e.target.value)}
                          />
                          <select
                            value={ai.model}
                            onChange={e => {
                              if (e.target.value === '__custom__') setModelCustom(true)
                              else setAi({ ...ai, model: e.target.value })
                            }}
                          >
                            {(() => {
                              const q = modelQuery.trim().toLowerCase()
                              const list = q ? models.filter(m => m.toLowerCase().includes(q)) : models
                              const shown = list.slice(0, 300)
                              if (ai.model && !shown.includes(ai.model)) shown.unshift(ai.model)
                              return (
                                <>
                                  {!q && <option value="" disabled hidden>Pick a model…</option>}
                                  {shown.map(m => <option key={m} value={m}>{m}</option>)}
                                  <option value="__custom__">Custom model name…</option>
                                </>
                              )
                            })()}
                          </select>
                        </>
                      ) : (
                        <input
                          className="ai-input"
                          value={ai.model}
                          placeholder="e.g. gpt-4o-mini"
                          onChange={e => setAi({ ...ai, model: e.target.value })}
                        />
                      )}
                    </label>
                    <button
                      type="button"
                      className="btn ghost small ai-fetch-btn"
                      onClick={() => void loadModels()}
                      disabled={modelsLoading}
                      title="Query the provider's /models endpoint"
                    >
                      {modelsLoading ? 'Loading…' : 'Fetch models'}
                    </button>
                  </div>
                  {modelsStatus && <p className="theme-note">{modelsStatus}</p>}

                  <label className="ai-field" style={{ marginTop: 12 }}>
                    <span>Tool capability for this model</span>
                    <select
                      value={ai.capabilityOverrides?.[ai.model.trim().toLowerCase()]?.toolSupport ?? 'auto'}
                      onChange={e => saveToolSupport(e.target.value as 'auto' | AiToolSupport)}
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="native">Native tool calling</option>
                      <option value="emulated">Text/emulated tools</option>
                      <option value="none">No tools</option>
                    </select>
                    <small className="theme-note">
                      Override this when a custom provider’s model supports tools differently from its name suggests.
                    </small>
                  </label>

                  <label className="ai-field" style={{ marginTop: 12 }}>
                    <span>Thinking budget</span>
                    <select
                      value={ai.capabilityOverrides?.[ai.model.trim().toLowerCase()]?.reasoning === true
                        ? 'on'
                        : ai.capabilityOverrides?.[ai.model.trim().toLowerCase()]?.reasoning === false ? 'off' : 'auto'}
                      onChange={e => saveReasoning(e.target.value as 'auto' | 'on' | 'off')}
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="on">Always bound</option>
                      <option value="off">Never send</option>
                    </select>
                    <small className="theme-note">
                      Reasoning models think before they answer. The app caps that
                      thinking so extraction stays quick — auto-detect sends it
                      only to models that support it. Turn it on if your
                      gateway uses a name the app does not recognise; a
                      provider that refuses it is remembered and skipped.
                    </small>
                  </label>

                  <h5 className="ai-label" style={{ marginTop: 16 }}>Models per task</h5>
                  <p className="theme-note" style={{ marginTop: 0 }}>
                    Leave everything on the default to use the main model above
                    for every feature, or give a feature its own model{models.length ? ' — pick from the loaded list' : ''}.
                  </p>
                  <div className="ai-task-models">
                    {AI_TASKS.map(t => {
                      const current = ai.taskModels?.[t.kind] ?? ''
                      const options = models.length
                        ? models
                        : current ? [current] : []
                      return (
                        <label key={t.kind} className="ai-field ai-task-row">
                          <span title={t.hint}>{t.label}</span>
                          <select
                            value={current}
                            onChange={e => saveTaskModel(t.kind, e.target.value)}
                          >
                            <option value="">Default ({ai.model || 'main model'})</option>
                            {options.filter(m => m !== ai.model || m === current).map(m => (
                              <option key={m} value={m}>{m}</option>
                            ))}
                            {current && !options.includes(current) && (
                              <option value={current}>{current}</option>
                            )}
                          </select>
                        </label>
                      )
                    })}
                  </div>

                  <label className="ai-field">
                    <span>API key</span>
                    <input
                      type="password"
                      className="ai-input"
                      value={ai.apiKey}
                      placeholder={ai.hasKey ? `Saved (…${ai.keyHint ?? ''})` : 'Enter API key'}
                      autoComplete="off"
                      onChange={e => setAi({ ...ai, apiKey: e.target.value })}
                    />
                  </label>

                  <div className="ai-actions">
                    <button className="btn primary small" onClick={() => void saveAi()} disabled={aiSaving}>
                      {aiSaving ? 'Saving…' : 'Save config'}
                    </button>
                    <button className="btn ghost small" onClick={() => void testAi()} disabled={aiTesting}>
                      {aiTesting ? 'Testing…' : 'Test connection'}
                    </button>
                    {ai.hasKey && (
                      <button className="btn ghost small danger-btn" onClick={() => void removeKey()} disabled={aiSaving}>
                        Remove key
                      </button>
                    )}
                  </div>
                  {aiStatus && <p className="theme-note ai-status-note">{aiStatus}</p>}

                  <h5 className="ai-label" style={{ marginTop: 16 }}>Lookup prompt preset</h5>
                  <div className="segmented">
                    {ai.presets.prompts.map(p => (
                      <button key={p.id}
                        className={ai.promptId === p.id ? 'active' : ''}
                        onClick={() => savePromptChoice('lookup', p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  {ai.promptId === 'custom' && (
                    <>
                      <textarea
                        className="prompt-template-input"
                        rows={4}
                        placeholder="Your lookup prompt — required placeholders: {text}, {paragraph}, {langname}"
                        value={ai.promptCustom}
                        onChange={e => setAi({ ...ai, promptCustom: e.target.value })}
                      />
                      <p className="theme-note">
                        The body of the "My custom prompt…" preset. Save config to apply it.
                      </p>
                    </>
                  )}

                  <PromptManager
                    kind="lookup"
                    saved={ai.savedLookup}
                    activeId={ai.promptId}
                    onSelect={id => savePromptChoice('lookup', id)}
                    onSaved={list => setAi(a => a ? { ...a, savedLookup: list } : a)}
                  />

                  <h5 className="ai-label" style={{ marginTop: 16 }}>Translation style preset</h5>
                  <div className="segmented">
                    {ai.presets.translatePrompts.map(p => (
                      <button key={p.id}
                        className={ai.translatePromptId === p.id ? 'active' : ''}
                        onClick={() => savePromptChoice('translate', p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  {ai.translatePromptId === 'custom' && (
                    <>
                      <textarea
                        className="prompt-template-input"
                        rows={4}
                        placeholder="Your translation prompt — required placeholders: {text}, {langname}"
                        value={ai.translatePromptCustom}
                        onChange={e => setAi({ ...ai, translatePromptCustom: e.target.value })}
                      />
                      <p className="theme-note">
                        The body of the "My custom prompt…" preset. Save config to apply it.
                      </p>
                    </>
                  )}

                  <PromptManager
                    kind="translate"
                    saved={ai.savedTranslate}
                    activeId={ai.translatePromptId}
                    onSelect={id => savePromptChoice('translate', id)}
                    onSaved={list => setAi(a => a ? { ...a, savedTranslate: list } : a)}
                  />

                  <h5 className="ai-label" style={{ marginTop: 16 }}>AI chat instructions</h5>
                  <textarea
                    className="prompt-template-input"
                    rows={4}
                    placeholder="Optional extra instructions for the chat assistant — tone, language, focus…"
                    value={ai.chatPromptCustom}
                    onChange={e => setAi({ ...ai, chatPromptCustom: e.target.value })}
                  />
                  <p className="theme-note">
                    Added to the assistant's behavior for every chat. The
                    assistant already searches the book, reads chapters and
                    stays spoiler-free unless you allow spoilers in the chat.
                  </p>

                  <h5 className="ai-label" style={{ marginTop: 16 }}>Summary instructions</h5>
                  <textarea
                    className="prompt-template-input"
                    rows={3}
                    placeholder="Optional style rules for chapter and book summaries — length, focus, structure…"
                    value={ai.summaryPromptCustom}
                    onChange={e => setAi({ ...ai, summaryPromptCustom: e.target.value })}
                  />

                  <h5 className="ai-label" style={{ marginTop: 16 }}>Web search</h5>
                  <div className="segmented">
                    {([['off', 'Off'], ['on', 'On']] as ['off' | 'on', string][]).map(([value, label]) => (
                      <button key={value}
                        className={ai.webSearch === value ? 'active' : ''}
                        onClick={() => setAi({ ...ai, webSearch: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="theme-note">
                    Lets the chat assistant search the internet when a question
                    needs it, using the provider's built-in search (supported
                    by Anthropic; other providers use their book tools only).
                  </p>

                  <div className="ai-actions" style={{ marginTop: 12 }}>
                    <button className="btn primary small" onClick={() => void saveAi()} disabled={aiSaving}>
                      {aiSaving ? 'Saving…' : 'Save prompts & settings'}
                    </button>
                  </div>
                  {aiStatus && <p className="theme-note ai-status-note">{aiStatus}</p>}
                </div>
              )}
            </section>

            <section className="settings-group">
              <div className="settings-toggle-row">
                <span>AI calls</span>
                <div className="ai-health-actions">
                  <button
                    className="btn ghost small"
                    onClick={() => { void clearAiDiagnostics().then(() => setAiHealthNonce(n => n + 1)) }}
                    disabled={!aiHealth?.calls.length}
                  >Clear</button>
                </div>
              </div>
              <p className="theme-note">
                Every call this server has made to your provider, newest first — so
                "will it answer?" is something you can see. Kept in memory only:
                restarting the server empties it.
              </p>
              {aiHealth?.calls.length ? (
                <ul className="ai-call-list">
                  {[...aiHealth.calls].reverse().slice(0, 20).map((c, i) => (
                    <li key={`${c.at}-${i}`} className={`ai-call ${c.ok ? 'ok' : 'fail'}`}>
                      <span className="ai-call-dot" aria-hidden="true" />
                      <span className="ai-call-kind">{c.kind}</span>
                      <span className="ai-call-model" title={`${c.provider} · ${c.model}`}>{c.model || c.provider}</span>
                      <span className="ai-call-when">{relTime(c.at)}</span>
                      <span className="ai-call-ms">{c.latencyMs} ms</span>
                      {!c.ok && (
                        <span className="ai-call-error">
                          {c.errorKind}{c.retryAfterSeconds ? ` · retry in ${c.retryAfterSeconds}s` : ''}
                          {c.detail || c.message ? ` — ${c.detail ?? c.message}` : ''}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="theme-note">No calls yet in this session.</p>
              )}
              {aiHealth?.usage && aiHealth.usage.requests > 0 && (
                <>
                  <h5 className="ai-label" style={{ marginTop: 12 }}>What the AI has used</h5>
                  <p className="theme-note" style={{ marginTop: 0 }}>
                    {aiHealth.usage.requests} request{aiHealth.usage.requests === 1 ? '' : 's'} to your
                    provider
                    {aiHealth.usage.reportedCalls > 0
                      ? ` · ${aiHealth.usage.totalTokens.toLocaleString()} tokens`
                      : ' · this provider does not report token counts'}
                    {aiHealth.usage.costUsd != null
                      ? ` · about $${aiHealth.usage.costUsd.toFixed(3)}`
                      : aiHealth.usage.reportedCalls > 0
                        ? ' · this provider does not report a cost'
                        : ''}
                    .
                  </p>
                </>
              )}
              {aiHealth?.refusals?.length ? (
                <>
                  <h5 className="ai-label" style={{ marginTop: 12 }}>What this provider refused</h5>
                  <p className="theme-note" style={{ marginTop: 0 }}>
                    A provider that answers 400 to a request parameter is believed:
                    the app stops sending it, so the feature keeps working. Change
                    the model or provider to start over.
                  </p>
                  <ul className="ai-call-list">
                    {aiHealth.refusals.map((r, i) => (
                      <li key={`${r.model}-${i}`} className="ai-call">
                        <span className="ai-call-dot" aria-hidden="true" />
                        <span className="ai-call-kind">refused</span>
                        <span className="ai-call-model" title={`${r.provider} · ${r.baseUrl}`}>{r.model || r.provider}</span>
                        <span className="ai-call-error">{r.params.join(', ')}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </section>
          </>
        )
    }
  }

  const activeMeta = categories.find(c => c.id === tab) ?? categories[0]

  const panel = (
    <aside className={`settings-panel${isMobile ? ' settings-panel-sheet' : ' settings-panel-desktop'}`} role="dialog" aria-modal="true" aria-label="Settings" onMouseDown={e => e.stopPropagation()}>
      <header className="settings-header">
        {isMobile && !mobileMenu ? (
          <>
            <button
              className="sheet-back-btn"
              onClick={() => setMobileMenu(true)}
              title="Back"
              aria-label="Back to settings menu"
            >
              <ArrowLeft size={18} />
              <span>Back</span>
            </button>
            <h3 className="settings-header-title">{activeMeta.label}</h3>
          </>
        ) : (
          <h3 className="settings-header-title">Reading settings</h3>
        )}
        <button className="modal-close" onClick={onClose} title="Close (Esc)" aria-label="Close">
          <X size={16} />
        </button>
      </header>

      {isMobile ? (
        mobileMenu ? (
          <div className="settings-menu">
            {categories.map(c => {
              const Icon = c.icon
              return (
                <button
                  key={c.id}
                  className="settings-menu-row"
                  onClick={() => { setTab(c.id); setMobileMenu(false) }}
                >
                  <div className="settings-menu-item-left">
                    <span className="settings-menu-icon-wrap">
                      <Icon size={18} strokeWidth={1.9} />
                    </span>
                    <div className="settings-menu-item-text">
                      <span className="settings-menu-label">{c.label}</span>
                      <span className="settings-menu-desc">{c.description}</span>
                    </div>
                  </div>
                  <ChevronRight size={17} className="settings-menu-chevron" />
                </button>
              )
            })}
            <p className="theme-note settings-menu-note">
              Font and layout are remembered <strong>per book</strong>. The theme applies to the whole app.
            </p>
          </div>
        ) : (
          <div className="settings-groups">
            {renderCategoryContent(tab)}
          </div>
        )
      ) : (
        <div className="settings-desktop-body">
          <nav className="settings-nav" aria-label="Settings categories">
            {categories.map(c => {
              const Icon = c.icon
              const isActive = tab === c.id
              return (
                <button
                  key={c.id}
                  className={`settings-nav-item${isActive ? ' active' : ''}`}
                  onClick={() => setTab(c.id)}
                  title={c.description}
                >
                  <Icon size={16} strokeWidth={1.9} />
                  <span>{c.shortLabel}</span>
                </button>
              )
            })}
          </nav>
          <div className="settings-groups settings-content">
            {renderCategoryContent(tab)}
          </div>
        </div>
      )}

      <footer className="settings-footer">
        {canInstall && (
          <button className="install-btn" onClick={() => void promptInstall()}>
            <Download size={13} /> Install app
          </button>
        )}
        {!isStandalone && isIOS && (
          <p className="theme-note install-note">Install: Share → Add to Home Screen</p>
        )}
        <span>Press <kbd>?</kbd> for keyboard shortcuts</span>
      </footer>
    </aside>
  )

  return isMobile ? (
    <BottomSheet open onClose={onClose} onEscape={handleEscape} snapHeight={0.82}>
      {panel}
    </BottomSheet>
  ) : (
    <div className="settings-backdrop" onMouseDown={onClose}>
      {panel}
    </div>
  )
}
