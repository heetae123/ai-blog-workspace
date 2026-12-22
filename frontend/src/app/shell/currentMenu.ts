import { sectionMenuPath } from '../../shared/sections'

/** `/posts/` and `/posts` are the same page. */
export function cleanPath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

/** The one menu path that is "current": the exact match, else its section (MODULE_CONTRACTS 11.4), else the closest menu ancestor. */
export function currentMenuPath(paths: string[], pathname: string): { path: string; exact: boolean } | null {
  if (paths.includes(pathname)) return { path: pathname, exact: true }
  const viaSection = sectionMenuPath(pathname)
  if (viaSection !== null && paths.includes(viaSection)) return { path: viaSection, exact: false }
  let best: string | null = null
  for (const p of paths) {
    if (p !== '/' && pathname.startsWith(`${p}/`) && (best === null || p.length > best.length)) best = p
  }
  return best === null ? null : { path: best, exact: false }
}
