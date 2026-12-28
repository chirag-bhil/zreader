// chapter-mood vocabulary + adaptive theme tint parameters for the reading
// atmosphere features. Tints are applied over the user's chosen theme as a
// subtle color layer (strength-scaled), never replacing it.

import type { LucideIcon } from 'lucide-react'
import { Leaf, Zap, CloudRain, Sun, Flower2, MoonStar, Flame, BookOpen } from 'lucide-react'

export const MOODS = ['calm', 'tense', 'sad', 'joyful', 'romantic', 'dark', 'energetic', 'neutral'] as const
export type Mood = typeof MOODS[number]

export const MOOD_LABELS: Record<Mood, string> = {
  calm: 'Calm',
  tense: 'Tense',
  sad: 'Sad',
  joyful: 'Joyful',
  romantic: 'Romantic',
  dark: 'Dark',
  energetic: 'Energetic',
  neutral: 'Neutral',
}

export const MOOD_ICONS: Record<Mood, LucideIcon> = {
  calm: Leaf,
  tense: Zap,
  sad: CloudRain,
  joyful: Sun,
  romantic: Flower2,
  dark: MoonStar,
  energetic: Flame,
  neutral: BookOpen,
}

// per-mood color deltas (hue shift in degrees, darkness 0..1, saturation
// multiplier); calm/neutral stay untouched so most books read naturally
export const MOOD_TINTS: Record<Mood, { hue: number; darken: number; saturate: number }> = {
  calm: { hue: 0, darken: 0, saturate: 1 },
  tense: { hue: -25, darken: 0.12, saturate: 0.85 },
  sad: { hue: -18, darken: 0.07, saturate: 0.75 },
  joyful: { hue: 20, darken: -0.06, saturate: 1.15 },
  romantic: { hue: 14, darken: -0.07, saturate: 1.1 },
  dark: { hue: -30, darken: 0.2, saturate: 0.8 },
  energetic: { hue: 12, darken: -0.09, saturate: 1.2 },
  neutral: { hue: 0, darken: 0, saturate: 1 },
}

const MOOD_BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,th,figcaption'

function isHiddenElement(el: Element): boolean {
  return el.hasAttribute('hidden')
    || el.getAttribute('aria-hidden') === 'true'
    || (el.getAttribute('style') ?? '').replace(/\s/g, '').toLowerCase().includes('display:none')
}

export function normalizeMoodText(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
}

/** Extract readable EPUB prose while dropping document chrome and metadata. */
export function extractMoodText(doc: Document): string {
  const body = doc.body
  if (!body) return ''
  const clone = body.cloneNode(true) as HTMLElement
  clone.querySelectorAll('script,style,noscript,template,nav,[hidden],[aria-hidden="true"]')
    .forEach(el => el.remove())
  return normalizeMoodText(clone.innerText || clone.textContent || '')
}

/** Return the current paragraph plus a small surrounding scene. */
export function extractSceneText(doc: Document, range: Range | null): string {
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(MOOD_BLOCKS))
    .filter(el => !isHiddenElement(el))
    .map(el => ({ el, text: normalizeMoodText(el.innerText || el.textContent || '') }))
    .filter(item => item.text.length > 0)
  if (!candidates.length) return normalizeMoodText(range?.toString() ?? '')
  const node = range?.startContainer ?? null
  let index = node
    ? candidates.findIndex(item => item.el === node || item.el.contains(node))
    : -1
  if (index < 0) index = Math.min(candidates.length - 1, Math.floor(candidates.length / 2))
  const start = Math.max(0, index - 1)
  const end = Math.min(candidates.length, index + 2)
  return normalizeMoodText(candidates.slice(start, end).map(item => item.text).join('\n'))
}

/** Stable short key used to cache a specific chapter/scene text snapshot. */
export function moodContextHash(text: string): string {
  let hash = 2166136261
  for (const code of normalizeMoodText(text)) {
    hash ^= code.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/* ---------- color math (kept local to this module) ---------- */

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  if (h.length === 3) {
    return [
      parseInt(h[0]! + h[0], 16),
      parseInt(h[1]! + h[1], 16),
      parseInt(h[2]! + h[2], 16),
    ]
  }
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number) => clamp255(v).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

function rgbToHsl([r, g, b]: [number, number, number]): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [h * 60, s, l]
}

function hslToHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r: number, g: number, b: number
  if (h < 60) { r = c; g = x; b = 0 }
  else if (h < 120) { r = x; g = c; b = 0 }
  else if (h < 180) { r = 0; g = c; b = x }
  else if (h < 240) { r = 0; g = x; b = c }
  else if (h < 300) { r = x; g = 0; b = c }
  else { r = c; g = 0; b = x }
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255)
}

// apply a mood tint to a hex color, scaled by strength (0..1)
export function moodTintColor(hex: string, mood: Mood, strength: number): string {
  const t = MOOD_TINTS[mood]
  if (!t.hue && !t.darken && t.saturate === 1) return hex
  const [r, g, b] = hexToRgb(hex)
  let [h, s, l] = rgbToHsl([r, g, b])
  h += t.hue * strength
  s = Math.min(1, Math.max(0, s * (1 + (t.saturate - 1) * strength)))
  l = Math.min(1, Math.max(0, l + t.darken * strength))
  return hslToHex(h, s, l)
}

// same tint for a CSS color string as computed styles report it
// (rgb()/rgba()/#hex) — returns the input unchanged when unparseable
export function moodTintCssColor(color: string, mood: Mood, strength: number): string {
  const raw = color.trim()
  const fn = raw.match(/^rgba?\(([^)]+)\)$/i)
  let hex: string | null = null
  if (fn) {
    const parts = fn[1]!.split(/[,\s/]+/).filter(Boolean).map(Number)
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      hex = '#' + parts.slice(0, 3)
        .map(v => clamp255(v).toString(16).padStart(2, '0'))
        .join('')
    }
  } else if (/^#[0-9a-f]{3}$/i.test(raw)) hex = raw
  else if (/^#[0-9a-f]{6}$/i.test(raw)) hex = raw
  else if (/^#[0-9a-f]{8}$/i.test(raw)) hex = raw.slice(0, 7)
  return hex ? moodTintColor(hex, mood, strength) : color
}

// sample a section's text for mood classification: evenly spaced windows so
// the whole chapter's tone is represented without sending full text
export function sampleTextForMood(bodyText: string): string {
  const text = normalizeMoodText(bodyText).replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const WINDOWS = 5
  const WIN_LEN = 300
  if (text.length <= WIN_LEN * WINDOWS) return text.slice(0, 1800)
  const parts: string[] = []
  const stride = (text.length - WIN_LEN) / (WINDOWS - 1)
  for (let i = 0; i < WINDOWS; i++) {
    const start = Math.round(i * stride)
    parts.push(text.slice(start, start + WIN_LEN))
  }
  return parts.join(' … ').slice(0, 2000)
}
