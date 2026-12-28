/**
 * Back-key coordination (Android native app): overlays push a handler while
 * open; the last one wins and consumes the event. The app-level handler
 * (exit reader / leave app) only fires when nothing else consumed it.
 */
const handlers: (() => boolean)[] = []

export function pushBackHandler(h: () => boolean): () => void {
  handlers.push(h)
  return () => {
    const i = handlers.indexOf(h)
    if (i >= 0) handlers.splice(i, 1)
  }
}

export function handleBack(): boolean {
  const h = handlers[handlers.length - 1]
  return h ? h() : false
}
