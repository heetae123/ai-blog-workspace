/**
 * CSRF token handling (MODULE_CONTRACTS 12.1, 21: one frontend image for every environment).
 *
 * The token comes from the body of GET /auth/csrf, which the app calls at start, after login, and again
 * once when a request fails with CSRF_FAILED. It is kept in memory only (never persisted). Reading the
 * cookie by name is not needed: every environment shares host 127.0.0.1, so the browser holds several
 * aibw_<env>_csrftoken cookies and the environment-neutral image could not tell them apart.
 * VITE_CSRF_COOKIE_NAME, if set (dev server), is only a fallback before the first GET /auth/csrf.
 */
let memoryToken: string | null = null

export function rememberCsrfToken(token: string | null): void {
  memoryToken = token
}

function readCookie(name: string): string | null {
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
  return null
}

/** The last token from GET /auth/csrf; before that, the optional dev cookie fallback. */
export function readCsrfToken(): string | null {
  if (memoryToken) return memoryToken
  const devName = import.meta.env.VITE_CSRF_COOKIE_NAME ?? (import.meta.env.DEV ? 'aibw_test_csrftoken' : undefined)
  return devName ? readCookie(devName) : null
}
