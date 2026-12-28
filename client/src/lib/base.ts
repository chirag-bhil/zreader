/* Server addressing is same-origin: the web app (desktop + PWA) is served
 * by the same Express process it talks to, so API and asset paths are used
 * as-is. No native app / remote-server indirection anymore. */

export function apiUrl(path: string): string {
  return path
}

/** same-origin absolute URLs shipped in the API (covers, book files) */
export function assetUrl(path: string): string {
  return path
}
