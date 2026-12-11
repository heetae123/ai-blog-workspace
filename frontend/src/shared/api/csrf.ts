/**
 * CSRF cookie name is a build-time value (VITE_CSRF_COOKIE_NAME), one exact name per environment,
 * because all environments share host 127.0.0.1 and the browser sends every environment's cookies.
 * The test name is only a dev-server / unit-test fallback (import.meta.env.DEV).
 * In a production build with no value we throw when a token is needed (unsafe requests) instead of
 * silently sending no token or guessing a name; the Dockerfile also fails the build when it is empty.
 * It is lazy (not at module load) so the read-only screens still render.
 */
export function csrfCookieName(): string {
  const configured = import.meta.env.VITE_CSRF_COOKIE_NAME
  if (configured) return configured
  if (import.meta.env.DEV) return 'aibw_test_csrftoken'
  throw new Error('VITE_CSRF_COOKIE_NAME was not set at build time.')
}

/**
 * Token returned by GET /auth/csrf, kept in memory only as a fallback for when the cookie cannot be read
 * (never persisted). The cookie always wins because the server rotates it at login.
 */
let memoryToken: string | null = null

export function rememberCsrfToken(token: string | null): void {
  memoryToken = token
}

/** Read the CSRF token from document.cookie (never from localStorage), falling back to the last GET /auth/csrf body. */
export function readCsrfToken(): string | null {
  const name = csrfCookieName()
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      } catch {
        return null
      }
    }
  }
  return memoryToken
}
