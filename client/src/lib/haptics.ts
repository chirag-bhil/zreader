/** tiny tactile feedback for touch actions (Android PWA equivalent of
 *  Readest's tauri-plugin-haptics) — desktop browsers ignore it */
export function haptic(pattern: number | number[] = 8) {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate(pattern) } catch { /* unsupported */ }
  }
}
