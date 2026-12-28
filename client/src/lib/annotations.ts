export const HIGHLIGHT_COLORS = {
  yellow: '#f1c40f',
  green: '#2ecc71',
  pink: '#e84393',
  blue: '#3498db',
  orange: '#e67e22',
  purple: '#9b59b6',
} as const

export type HighlightColor = keyof typeof HIGHLIGHT_COLORS

export const HIGHLIGHT_COLOR_LIST = Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]

export interface CustomHighlightColor {
  hex: string
  label: string
}

/** resolve a color id to a hex: defaults by key, custom colors are stored
 *  by their own hex, anything unknown falls back to yellow */
export function highlightColorHex(id: string | null): string {
  if (id && /^#[0-9a-fA-F]{6}$/.test(id)) return id
  return HIGHLIGHT_COLORS[id as HighlightColor] ?? '#f7c948'
}

/** the full picker palette: 6 defaults + user custom colors */
export function getHighlightColorList(customs: CustomHighlightColor[]): string[] {
  return [
    ...HIGHLIGHT_COLOR_LIST,
    ...customs.filter(c => /^#[0-9a-fA-F]{6}$/.test(c.hex)).map(c => c.hex.toLowerCase()),
  ]
}