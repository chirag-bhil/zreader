export interface ScrollRenderer {
  scrollBy(dx: number, dy: number): void
}

/** Foliate's paginator consumes exactly one axis (vertical ? dy : dx), so a
 * single diagonal feed moves once — the old code issued two scrollBy calls
 * per animation frame, the second always a no-op that still hit layout. */
export function scrollRendererBy(renderer: ScrollRenderer, distance: number): boolean {
  if (!Number.isFinite(distance) || distance <= 0) return false
  try {
    renderer.scrollBy(distance, distance)
    return true
  } catch {
    return false // renderer may be between section teardown and reload
  }
}
