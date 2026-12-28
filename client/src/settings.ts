import { useEffect, useState } from 'react'
import type { CustomTheme, ReaderSettings, ThemeMode } from './types'

export interface ThemeBase {
  bg: string
  fg: string
  primary: string
}

export interface AppTheme {
  name: string
  label: string
  light: ThemeBase
  dark: ThemeBase
}

export interface AppPalette {
  bg: string
  surface: string
  surface2: string
  border: string
  text: string
  muted: string
  accent: string
  onAccent: string
  danger: string
  backdrop: string
  /** scrim behind modals/drawers — darker than backdrop; themed, or light
   *  themes inherit a heavy black scrim from the static :root */
  backdropStrong: string
  warn: string
  success: string
}

/* ---------- tiny hex-color helpers ---------- */

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)))

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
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

function mix(a: string, b: string, t: number): string {
  const [ra, ga, ba] = hexToRgb(a)
  const [rb, gb, bb] = hexToRgb(b)
  return rgbToHex(ra + (rb - ra) * t, ga + (gb - ga) * t, ba + (bb - ba) * t)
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

function desaturate(hex: string, factor: number): string {
  const [h, s, l] = rgbToHsl(hexToRgb(hex))
  return hslToHex(h, s * factor, l)
}

function isDarkHex(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5
}

/* ---------- themes (Readest palette) ---------- */

export const themes: AppTheme[] = [
  {
    name: 'default',
    label: 'Default',
    light: { bg: '#ffffff', fg: '#171717', primary: '#0066cc' },
    dark: { bg: '#222222', fg: '#e0e0e0', primary: '#77bbee' },
  },
  {
    name: 'gray',
    label: 'Gray',
    light: { bg: '#e0e0e0', fg: '#222222', primary: '#4488cc' },
    dark: { bg: '#3f3f3f', fg: '#c6c6c6', primary: '#88ccee' },
  },
  {
    name: 'sepia',
    label: 'Sepia',
    light: { bg: '#f1e8d0', fg: '#5b4636', primary: '#008b8b' },
    dark: { bg: '#342e25', fg: '#ffd595', primary: '#48d1cc' },
  },
  {
    name: 'grass',
    label: 'Grass',
    light: { bg: '#d7dbbd', fg: '#232c16', primary: '#177b4d' },
    dark: { bg: '#333627', fg: '#d8deba', primary: '#a6d608' },
  },
  {
    name: 'cherry',
    label: 'Cherry',
    light: { bg: '#f0d1d5', fg: '#4e1609', primary: '#de3838' },
    dark: { bg: '#462f32', fg: '#e5c4c8', primary: '#ff646e' },
  },
  {
    name: 'sky',
    label: 'Sky',
    light: { bg: '#cedef5', fg: '#262d48', primary: '#2d53e5' },
    dark: { bg: '#282e47', fg: '#babee1', primary: '#ff646e' },
  },
  {
    name: 'solarized',
    label: 'Solarized',
    light: { bg: '#fdf6e3', fg: '#586e75', primary: '#268bd2' },
    dark: { bg: '#002b36', fg: '#93a1a1', primary: '#268bd2' },
  },
  {
    name: 'gruvbox',
    label: 'Gruvbox',
    light: { bg: '#fbf1c7', fg: '#3c3836', primary: '#076678' },
    dark: { bg: '#282828', fg: '#ebdbb2', primary: '#83a598' },
  },
  {
    name: 'nord',
    label: 'Nord',
    light: { bg: '#eceff4', fg: '#2e3440', primary: '#5e81ac' },
    dark: { bg: '#2e3440', fg: '#d8dee9', primary: '#88c0d0' },
  },
  {
    name: 'contrast',
    label: 'Contrast',
    light: { bg: '#ffffff', fg: '#000000', primary: '#0066cc' },
    dark: { bg: '#000000', fg: '#ffffff', primary: '#77bbee' },
  },
  {
    name: 'sunset',
    label: 'Sunset',
    light: { bg: '#fff7f0', fg: '#423126', primary: '#fe6b64' },
    dark: { bg: '#3c2b25', fg: '#f6e1d7', primary: '#ff9c94' },
  },
  {
    name: 'ocean',
    label: 'Ocean',
    light: { bg: '#e6f4f5', fg: '#17343b', primary: '#127c82' },
    dark: { bg: '#102d33', fg: '#c7e5e6', primary: '#71d1d3' },
  },
  {
    name: 'lavender',
    label: 'Lavender',
    light: { bg: '#f2eefb', fg: '#302849', primary: '#7756b3' },
    dark: { bg: '#272039', fg: '#ddd2f4', primary: '#b89cf0' },
  },
  {
    name: 'moss',
    label: 'Moss',
    light: { bg: '#edf3e7', fg: '#253522', primary: '#3d7d4a' },
    dark: { bg: '#1e2a21', fg: '#d4e5d2', primary: '#8ecb8f' },
  },
  {
    name: 'ink',
    label: 'Ink',
    light: { bg: '#eef1f7', fg: '#1b2638', primary: '#3d6ea8' },
    dark: { bg: '#121a29', fg: '#d7e2f4', primary: '#86b9f3' },
  },
  {
    name: 'rosewood',
    label: 'Rosewood',
    light: { bg: '#faeeee', fg: '#3d2028', primary: '#a9405e' },
    dark: { bg: '#321b24', fg: '#f1ceda', primary: '#f18aaa' },
  },
]

export const themeNames = themes.map(t => t.name)

/** One-click combinations for readers who want a finished look without
    tuning colors and textures separately. These only change appearance; a
    reader's typography, layout, accessibility and book overrides stay put.
    A preset may pin a brightness `mode` when its look IS a mode — "Calm dark
    page" must not resolve to the theme's near-white light palette in Auto. */
export interface ReadingPreset {
  id: string
  label: string
  description: string
  theme: string
  texture: string
  textureOpacity: number
  textureScale: number
  pageDepth: number
  mode?: ThemeMode
}

export const READING_PRESETS: ReadingPreset[] = [
  { id: 'classic-paper', label: 'Classic Paper', description: 'Warm matte paper', theme: 'sepia', texture: 'paper', textureOpacity: 0.55, textureScale: 1, pageDepth: 0.25 },
  { id: 'old-library', label: 'Old Library', description: 'Aged, fibrous stock', theme: 'sepia', texture: 'parchment', textureOpacity: 0.48, textureScale: 1.15, pageDepth: 0.32 },
  { id: 'clean-focus', label: 'Clean Focus', description: 'Plain and distraction-free', theme: 'default', texture: 'none', textureOpacity: 0, textureScale: 1, pageDepth: 0 },
  { id: 'midnight-ink', label: 'Midnight Ink', description: 'Calm dark page', theme: 'ink', texture: 'paper', textureOpacity: 0.18, textureScale: 1.15, pageDepth: 0.22, mode: 'dark' },
  { id: 'forest-notebook', label: 'Forest Notebook', description: 'Muted green paper', theme: 'moss', texture: 'linen', textureOpacity: 0.28, textureScale: 1.1, pageDepth: 0.25 },
  { id: 'sunset-pages', label: 'Sunset Pages', description: 'Gentle evening warmth', theme: 'sunset', texture: 'cotton', textureOpacity: 0.3, textureScale: 0.9, pageDepth: 0.28 },
  { id: 'ocean-study', label: 'Ocean Study', description: 'Cool, clear concentration', theme: 'ocean', texture: 'cotton', textureOpacity: 0.24, textureScale: 1.25, pageDepth: 0.2 },
  { id: 'lavender-quiet', label: 'Lavender Quiet', description: 'Soft evening color', theme: 'lavender', texture: 'paper', textureOpacity: 0.24, textureScale: 1, pageDepth: 0.2 },
  { id: 'rose-novel', label: 'Rose Novel', description: 'Soft literary color', theme: 'rosewood', texture: 'parchment', textureOpacity: 0.26, textureScale: 1.05, pageDepth: 0.24 },
]

/** resolve a theme by name — user-created themes take precedence over the
    built-in set; unknown names fall back to the default theme */
export function themeByName(name: string, customThemes: CustomTheme[] = []): AppTheme {
  const custom = customThemes.find(c => c.name === name)
  if (custom) {
    return { name: custom.name, label: custom.label, light: custom.colors.light, dark: custom.colors.dark }
  }
  return themes.find(t => t.name === name) ?? themes[0]!
}

/** normalize a saved custom theme (defensive against old/broken storage) */
export function sanitizeCustomTheme(raw: unknown): CustomTheme | null {
  if (!raw || typeof raw !== 'object') return null
  const t = raw as Partial<CustomTheme>
  if (typeof t.name !== 'string' || !t.name.trim()) return null
  if (typeof t.label !== 'string' || !t.label.trim()) return null
  const c = t.colors as CustomTheme['colors']
  if (!c || !c.light || !c.dark) return null
  const valid = (v: unknown): v is string =>
    typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
  if (!valid(c.light.bg) || !valid(c.light.fg) || !valid(c.light.primary)) return null
  if (!valid(c.dark.bg) || !valid(c.dark.fg) || !valid(c.dark.primary)) return null
  // the name is interpolated into a CSS attribute selector — strip anything
  // that could break out of it (quotes, backslashes, newlines) or the whole
  // injected stylesheet dies and app theming silently breaks
  const safe = (v: string) => v.trim().replace(/["'\\\n\r\t]/g, '').slice(0, 60)
  return {
    name: safe(t.name),
    label: safe(t.label) || safe(t.name),
    colors: {
      light: { bg: c.light.bg, fg: c.light.fg, primary: c.light.primary },
      dark: { bg: c.dark.bg, fg: c.dark.fg, primary: c.dark.primary },
    },
  }
}

/* ---------- palette derivation (base-100/200/300, neutral, primary) ---------- */

export function paletteFrom(base: ThemeBase, isDark: boolean): AppPalette {
  const { bg, fg, primary } = base
  const toward = (target: string, t: number) => mix(bg, target, t)
  return {
    bg,
    surface: isDark ? toward('#ffffff', 0.05) : toward('#000000', 0.05),
    surface2: isDark ? toward('#ffffff', 0.12) : toward('#000000', 0.12),
    border: desaturate(isDark ? toward('#ffffff', 0.16) : toward('#000000', 0.14), 0.8),
    text: fg,
    muted: desaturate(mix(fg, bg, isDark ? 0.42 : 0.5), 0.8),
    accent: primary,
    onAccent: isDarkHex(primary) ? '#ffffff' : '#000000',
    danger: isDark ? '#e06c5c' : '#b34a3a',
    backdrop: isDark ? 'rgba(0, 0, 0, .45)' : 'rgba(24, 18, 10, .3)',
    backdropStrong: isDark ? 'rgba(0, 0, 0, .6)' : 'rgba(24, 18, 10, .45)',
    warn: isDark ? '#e6a23c' : '#b7791f',
    success: isDark ? '#5bb98c' : '#2f855a',
  }
}

/* ---------- font options / defaults ---------- */

export const fontOptions = [
  { name: 'Serif', value: 'Georgia, serif' },
  { name: 'Sans', value: 'system-ui, sans-serif' },
  { name: 'Mono', value: '"Courier New", monospace' },
]

/** Books are not only Latin: a Latin-only stack (Georgia) makes CJK glyphs
 *  fall back per-glyph to whatever the browser picks (often an ugly bitmap
 *  font). The built-in options gain CJK-capable fallbacks at CSS-build time,
 *  so stored settings and per-book overrides need no migration — unknown
 *  stacks (custom fonts) pass through untouched. */
export function normalizeFontStack(family: string): string {
  const v = (family ?? '').trim()
  if (v === 'Georgia, serif') {
    return 'Georgia, "Noto Serif CJK SC", "Noto Serif CJK JP", "Noto Serif CJK TC", "Noto Serif CJK KR", serif'
  }
  if (v === 'system-ui, sans-serif') {
    return 'system-ui, "Noto Sans CJK SC", "Noto Sans CJK JP", "Noto Sans CJK TC", "Noto Sans CJK KR", sans-serif'
  }
  if (v === '"Courier New", monospace') {
    return '"Courier New", "Noto Sans Mono CJK SC", monospace'
  }
  return v
}

export const defaultSettings: ReaderSettings = {
  flow: 'paginated',
  fontFamily: 'Georgia, serif',
  fontSize: 20,
  lineHeight: 1.6,
  theme: 'sepia',
  themeMode: 'auto',
  customThemes: [],
  texture: 'none',
  textureOpacity: 0.65,
  textureScale: 1,
  pageDepth: 0.24,
  pageWidth: 720,
  gap: 2.8,
  tapZones: 'sides',
  zoom: 100,
  brightness: 1,
  autoScrollSpeed: 100,
  standbyMinutes: 0,
  ttsRate: 100,
  ttsVoice: '',
  // Readest parity: natural "breathing" pauses — a small gap between
  // sentences, a longer one at paragraph ends (both rate-scaled)
  ttsSentenceGap: 0.15,
  ttsParagraphGap: 0.3,
  translateLang: 'en',
  lookupMode: 'dictionary',
  translateEngine: 'free',
  aidsFontSize: 13.5,
  keepScreenOn: false,
  // focus mode (chrome auto-hide while reading) is ON by default — that is
  // the shipped reading UX; turning it off pins the chrome always visible
  focusMode: true,
  rsvpWpm: 300,
  rsvpSpeak: true,
  wordSpacing: 0,
  letterSpacing: 0,
  textIndent: 2,
  paragraphMargin: 0,
  fullJustification: true,
  hyphenation: false,
  pageMarginTop: 0,
  pageMarginBottom: 0,
  pageMarginLeft: 0,
  pageMarginRight: 0,
  maxColumnCount: 2,
  maxBlockSize: 1400,
  atmosphereOn: false,
  atmosphereMusic: true,
  atmosphereVolume: 0.5,
  atmosphereVisual: true,
  atmosphereVisualStrength: 0.6,
  atmosphereTint: true,
  resumeLastBook: false,
  pageTurnAnimation: 'slide',
  // Character extraction is opt-in. Existing saved values are preserved by
  // loadSettings, while fresh installs do not spend provider quota silently.
  aiCharacters: false,
  // Keep the reader's AI tools discoverable by default; readers can hide the
  // navigation entries without disabling direct lookup/chat actions.
  showCharactersSidebar: true,
  showAiSidebar: true,
  // annotation styling: fixed 6-color palette + solid opacity by default;
  // the editor adds custom colors and a translucency slider
  customHighlightColors: [],
  highlightOpacity: 1,
  // selection toolbar tools (ids, in order) — customize in Settings → Theme
  annotationTools: [
    'highlight', 'underline', 'squiggly', 'note', 'copy', 'quote',
    'lookup', 'translate', 'ai', 'fix', 'tts',
  ],
  // footer chrome: the sticky seek bar is the primary progress UI (no footer
  // anymore), so it defaults ON; remaining chapter time opt-in (Readest
  // defaults: showRemainingTime/showRemainingPages/showStickyProgressBar all
  // false, but this app removed the footer, so the bar must be on by default)
  showStickyProgressBar: true,
  showRemainingTime: true,
}

const legacyThemes: Record<string, Partial<ReaderSettings>> = {
  light: { theme: 'default', themeMode: 'light' },
  dark: { theme: 'default', themeMode: 'dark' },
  black: { theme: 'contrast', themeMode: 'dark' },
}

export function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem('zreader.settings')
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReaderSettings>
      const oldPageDepth = (parsed as Partial<ReaderSettings> & { textureVignette?: number }).textureVignette
      if (typeof parsed.pageDepth !== 'number' && typeof oldPageDepth === 'number') parsed.pageDepth = oldPageDepth
      delete (parsed as Partial<ReaderSettings> & { textureVignette?: number }).textureVignette
      if (parsed.texture === 'concrete') parsed.texture = 'cotton'
      if (parsed.texture === 'leaves') parsed.texture = 'linen'
      if (parsed.texture === 'scrapbook' || parsed.texture === 'sand') parsed.texture = 'parchment'
      // settingsVersion 2 (2026-08-13): focusMode was a dead setting whose
      // stored value was always the old default false — every unversioned
      // false predates the feature, so migrate it to the shipped default
      if (!(parsed as { settingsVersion?: number }).settingsVersion && parsed.focusMode === false) {
        delete parsed.focusMode
      }
      if (parsed.theme && !themeNames.includes(parsed.theme as string)) {
        const legacy = legacyThemes[parsed.theme as string]
        if (legacy) Object.assign(parsed, legacy)
      }
      const customs = Array.isArray(parsed.customThemes)
        ? parsed.customThemes.map(sanitizeCustomTheme).filter((c): c is CustomTheme => !!c)
        : []
      if (!themeNames.includes(parsed.theme as string) && !customs.some(c => c.name === parsed.theme)) {
        delete parsed.theme
      }
      if (parsed.themeMode !== 'light' && parsed.themeMode !== 'dark' && parsed.themeMode !== 'auto') {
        delete parsed.themeMode
      }
      return { ...defaultSettings, ...parsed, customThemes: customs }
    }
  } catch { /* ignore */ }
  return { ...defaultSettings }
}

export function saveSettings(settings: ReaderSettings) {
  // settingsVersion lets loadSettings distinguish pre-2026-08-13 stored
  // values (dead focusMode false) from intentional current ones
  localStorage.setItem('zreader.settings', JSON.stringify({ ...settings, settingsVersion: 2 }))
}

/* ---------- per-book appearance overrides ----------
 * Stored in localStorage (NOT the server): fonts/layout are a per-device
 * choice — a phone and a desktop legitimately prefer different sizes. Only
 * reading progress is shared across devices. */
const bookSettingsKey = (bookId: string) => `zr:book-settings:${bookId}`

export function loadBookOverrides(bookId: string): Partial<ReaderSettings> {
  try {
    const raw = localStorage.getItem(bookSettingsKey(bookId))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>
    delete parsed.theme // theme is app-wide now
    return parsed
  } catch {
    return {}
  }
}

export function saveBookOverrides(bookId: string, patch: Partial<ReaderSettings>) {
  try {
    const existing = loadBookOverrides(bookId)
    localStorage.setItem(bookSettingsKey(bookId), JSON.stringify({ ...existing, ...patch }))
  } catch { /* quota / privacy mode — overrides are best-effort */ }
}

export function clearBookOverrides(bookId: string) {
  try { localStorage.removeItem(bookSettingsKey(bookId)) } catch { /* ignore */ }
}

/* ---------- theme mode resolution ---------- */

export function usePrefersDark(): boolean {
  const [dark, setDark] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true,
  )
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return dark
}

export function isDarkMode(themeMode: ThemeMode, prefersDark: boolean): boolean {
  return themeMode === 'dark' || (themeMode === 'auto' && prefersDark)
}

/* ---------- app chrome theming ---------- */

let themeStyleEl: HTMLStyleElement | null = null

export function applyAppTheme(themeName: string, isDark: boolean, customThemes: CustomTheme[] = []) {
  const theme = themeByName(themeName, customThemes)
  const p = paletteFrom(isDark ? theme.dark : theme.light, isDark)
  if (!themeStyleEl) {
    themeStyleEl = document.createElement('style')
    themeStyleEl.id = 'zreader-app-theme'
    document.head.append(themeStyleEl)
  }
  themeStyleEl.textContent = `
    :root[data-theme='${themeName}-${isDark ? 'dark' : 'light'}'] {
      color-scheme: ${isDark ? 'dark' : 'light'};
      --bg: ${p.bg};
      --surface: ${p.surface};
      --surface-2: ${p.surface2};
      --border: ${p.border};
      --text: ${p.text};
      --muted: ${p.muted};
      --accent: ${p.accent};
      --on-accent: ${p.onAccent};
      --danger: ${p.danger};
      --backdrop: ${p.backdrop};
      --backdrop-strong: ${p.backdropStrong};
      --warn: ${p.warn};
      --success: ${p.success};
    }
  `
}

/* ---------- reader content CSS ---------- */

const formatHint: Record<string, string> = {
  'font/ttf': "format('truetype')",
  'font/otf': "format('opentype')",
  'font/woff': "format('woff')",
  'font/woff2': "format('woff2')",
  'application/font-ttf': "format('truetype')",
  'application/font-otf': "format('opentype')",
  'application/font-woff': "format('woff')",
  'application/font-woff2': "format('woff2')",
  'application/x-font-ttf': "format('truetype')",
  'application/x-font-otf': "format('opentype')",
  'application/x-font-woff': "format('woff')",
}

export function customFontFaces(fonts: { id: string; name: string; mime: string }[]): string {
  if (!fonts.length) return ''
  return fonts.map(f => {
    const family = f.name.replace(/["\\]/g, ' ')
    const hint = formatHint[f.mime] ?? ''
    // the reader sections live in blob: documents — a path-absolute /api URL
    // resolves against the blob base and never loads there; the absolute
    // origin URL is what makes uploaded fonts actually render in the book
    const url = new URL(`/api/fonts/${f.id}/file`, window.location.origin).href
    return `@font-face { font-family: "${family}"; src: url("${url}") ${hint}; font-display: swap; }`
  }).join('\n')
}

export function customFontOption(fonts: { id: string; name: string }[]): { name: string; value: string }[] {
  return fonts.map(f => ({ name: f.name, value: `"${f.name.replace(/["\\]/g, ' ')}", serif` }))
}

/* background-texture presets (procedural SVGs served from /textures/*.svg).
   The texture is applied to the EPUB body background itself so Foliate cannot
   paint the page background over a separate pseudo-layer. */
export const TEXTURE_PRESETS = [
  { id: 'none', name: 'None' },
  { id: 'paper', name: 'Fine paper' },
  { id: 'cotton', name: 'Cotton' },
  { id: 'parchment', name: 'Parchment' },
  { id: 'linen', name: 'Linen' },
  { id: 'newsprint', name: 'Newsprint' },
]

export function buildReaderMaterialCSS(settings: ReaderSettings, isDark: boolean): string {
  const base = isDark
    ? themeByName(settings.theme, settings.customThemes).dark
    : themeByName(settings.theme, settings.customThemes).light
  const id = settings.texture
  const opacity = Math.max(0, Math.min(1, settings.textureOpacity))
  const scale = Math.max(0.5, Math.min(2.5, settings.textureScale))
  const [r, g, b] = hexToRgb(base.bg)
  const texture = id && id !== 'none'
    ? `linear-gradient(rgba(${r}, ${g}, ${b}, ${(1 - opacity).toFixed(2)}), rgba(${r}, ${g}, ${b}, ${(1 - opacity).toFixed(2)})), url("${new URL(`/textures/${encodeURIComponent(id)}.svg`, window.location.origin).href}")`
    : 'none'
  return `
    :root {
      --theme-bg-color: ${base.bg};
      --zreader-page-depth: ${(Math.max(0, Math.min(0.7, settings.pageDepth)) * 100).toFixed(1)};
      --zreader-page-edge: ${isDark ? 'rgba(255, 255, 255, .08)' : 'rgba(70, 52, 32, .13)'};
    }
    html { background: ${base.bg} !important; }
    body {
      background-color: ${base.bg} !important;
      background-image: ${texture} !important;
      background-repeat: ${id && id !== 'none' ? 'no-repeat, repeat' : 'initial'} !important;
      background-size: ${id && id !== 'none' ? `cover, ${Math.round(512 * scale)}px ${Math.round(512 * scale)}px` : 'auto'} !important;
      background-blend-mode: ${id && id !== 'none' ? 'normal, soft-light' : 'normal'} !important;
    }
  `
}

export function buildReaderCSS(
  settings: ReaderSettings,
  isDark: boolean,
  fonts: { id: string; name: string; mime: string }[] = [],
): string {
  const base = isDark
    ? themeByName(settings.theme, settings.customThemes).dark
    : themeByName(settings.theme, settings.customThemes).light
  const faces = customFontFaces(fonts)
  // !important on typography: books ship their own px/em sizes on p, div and
  // headings, and foliate injects our CSS at normal cascade priority — so
  // without !important the user's font size/family silently loses to the
  // book's stylesheet (zoom still worked because it scales everything).
  // The p/li/div/pre/dd flatten is Readest's #5420 approach (normalize the
  // Readium body-copy element set so wrappers can't break the chain).
  return `
    ${faces ? faces + '\n' : ''}@namespace epub "http://www.idpf.org/2007/ops";
    :root {
      color-scheme: ${isDark ? 'dark' : 'light'};
      --tts-highlight: ${base.primary};
      --theme-bg-color: ${base.bg};
      --zreader-page-depth: ${(Math.max(0, Math.min(0.7, settings.pageDepth)) * 100).toFixed(1)};
      --zreader-page-edge: ${isDark ? 'rgba(255, 255, 255, .08)' : 'rgba(70, 52, 32, .13)'};
    }
    html { background: ${base.bg} !important; color: ${base.fg} !important; }
    html, body {
      font-family: ${normalizeFontStack(settings.fontFamily)} !important;
      font-size: ${settings.fontSize}px !important;
      -webkit-text-size-adjust: none;
      text-size-adjust: none;
    }
    body {
      background: ${base.bg} !important;
      color: ${base.fg} !important;
      zoom: ${(settings.zoom / 100).toFixed(3)};
      padding: ${settings.pageMarginTop}px ${settings.pageMarginRight}px ${settings.pageMarginBottom}px ${settings.pageMarginLeft}px;
    }
    h1 { font-size: 1.6em !important; }
    h2 { font-size: 1.4em !important; }
    h3 { font-size: 1.2em !important; }
    h4 { font-size: 1.05em !important; }
    h5, h6 { font-size: 1em !important; }
    p, li, div, pre, dd, td, th, figcaption, dt, address {
      font-size: max(1rem, 8px) !important;
    }
    /* reading-engine typography: no single-line widows/orphans at page
       breaks, long code lines wrap instead of clipping in a column, and
       Chromium's nicer paragraph rag where supported (ignored elsewhere) */
    p, li, blockquote, dd, td, th, figcaption, dt, address {
      widows: 2;
      orphans: 2;
    }
    pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    code { overflow-wrap: anywhere; }
    p, li { text-wrap: pretty; }
    /* family flatten: the same element set inherits the reader's family, so
       book CSS that sets font-family on p/div/span (very common) can no
       longer silently beat the font the reader picked — html/body alone is
       not enough, inheritance loses to any explicit rule. Headings are in
       the set too: a chapter title in the book's display font used to keep
       it no matter what the reader chose. This stylesheet still loses to
       book rules with !important and a higher specificity (.chapter p is
       the Calibre-conversion norm) — flattenBookTypography() re-asserts the
       same values inline per element on section load, which beats any
       author stylesheet. */
    p, li, div, pre, dd, td, th, figcaption, dt, address, blockquote, span,
    h1, h2, h3, h4, h5, h6 {
      font-family: inherit !important;
    }
    font[size="1"] { font-size: 8px; }
    font[size="2"] { font-size: 12px; }
    font[size="3"] { font-size: ${settings.fontSize}px; }
    font[size="4"] { font-size: ${Math.round(settings.fontSize * 1.2)}px; }
    font[size="5"] { font-size: ${Math.round(settings.fontSize * 1.5)}px; }
    font[size="6"] { font-size: ${Math.round(settings.fontSize * 2)}px; }
    font[size="7"] { font-size: ${Math.round(settings.fontSize * 3)}px; }
    [style*="font-size: 16px"], [style*="font-size:16px"] {
      font-size: 1rem !important;
    }
    p, li, blockquote, dd, td, th {
      line-height: ${settings.lineHeight} !important;
      word-spacing: ${settings.wordSpacing}px !important;
      letter-spacing: ${settings.letterSpacing}px !important;
      hyphens: ${settings.hyphenation ? 'auto' : 'manual'} !important;
      ${settings.fullJustification ? 'text-align: justify !important;' : ''}
    }
    p {
      text-indent: ${settings.textIndent}em !important;
      ${settings.paragraphMargin > 0 ? `margin: ${settings.paragraphMargin}em 0 !important;` : ''}
    }
    a {
      color: ${base.fg};
    }
    ${buildReaderMaterialCSS(settings, isDark)}
  `
}

/** Elements whose typography the reader owns (mirrors the family/size
    flatten in buildReaderCSS; headings keep their proportional sizes). */
const FAMILY_FLATTEN_SELECTOR =
  'p, li, div, pre, dd, td, th, figcaption, dt, address, blockquote, span, h1, h2, h3, h4, h5, h6'
const HEADINGS_FONT_SIZE: Record<string, string> = {
  H1: '1.6em', H2: '1.4em', H3: '1.2em', H4: '1.05em', H5: '1em', H6: '1em',
}

/** Re-assert the reader's font flatten INLINE on a section's elements, once
    per section load. buildReaderCSS's stylesheet rules lose to any book rule
    that is both !important and more specific than one element selector —
    `.chapter p { font-family: … !important }` is the Calibre-conversion norm,
    and it silently defeated the reader's font choice. A style-attribute
    declaration with !important outranks every author stylesheet, so this
    wins without an arms race over selector specificity. */
export function flattenBookTypography(doc: Document) {
  if (!doc?.body) return
  for (const el of doc.body.querySelectorAll<HTMLElement>(FAMILY_FLATTEN_SELECTOR)) {
    el.style.setProperty('font-family', 'inherit', 'important')
    // XHTML sections parse as XML documents: tagName keeps the source's
    // case there ('h1', not 'H1'), so normalize before the lookup
    const headingSize = HEADINGS_FONT_SIZE[el.tagName.toUpperCase()]
    if (headingSize) el.style.setProperty('font-size', headingSize, 'important')
    else el.style.setProperty('font-size', 'max(1rem, 8px)', 'important')
  }
}

export function useReaderSettings() {
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings)
  const patch = (partial: Partial<ReaderSettings>) =>
    setSettings(prev => ({ ...prev, ...partial }))
  return { settings, setSettings: patch }
}
