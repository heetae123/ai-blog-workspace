/** Top-level navigation to an external provider page. Isolated so tests can replace it (jsdom cannot navigate). */
export function assignLocation(url: string): void {
  window.location.assign(url)
}

/** http(s) absolute URL or a same-origin path; anything else (javascript:, data:) is refused. */
export function isSafeNavigationTarget(url: string): boolean {
  try {
    const parsed = new URL(url, window.location.origin)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/** A same-origin UI path ("/x"), never "//host" or a scheme. */
export function safeInternalPath(value: string | null | undefined, fallback = '/'): string {
  if (!value || !/^\/(?!\/)/.test(value) || value.includes('\\')) return fallback
  if (value === '/login' || value.startsWith('/login?')) return fallback
  return value
}
