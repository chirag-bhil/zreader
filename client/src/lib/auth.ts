/* Single source of truth for the optional bearer token (ZREADER_TOKEN).
   Lives in its own module so both the API client and the offline replay queue
   can authenticate without importing each other — api.ts already imports
   offline.ts, so a shared helper is the only way to avoid a cycle. */

const TOKEN_KEY = 'zreader.token'

export const authToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export const setAuthToken = (token: string): void => {
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    /* private mode / quota — the request just goes out unauthenticated */
  }
}

/** request headers carrying the bearer token when one is configured */
export const authHeaders = (init?: HeadersInit): Headers => {
  const headers = new Headers(init)
  const token = authToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  return headers
}
