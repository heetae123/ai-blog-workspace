import { Link, useLocation } from 'react-router'
import type { BadgeSource } from '../registry/types'
import type { BadgeCounts } from '../../shared/api/queries'
import { MENU_GROUP_LABEL } from '../registry/validate'
import type { MenuSection } from '../registry/registry'
import { Icon } from './icons'
import { sectionMenuPath } from '../../shared/sections'
import { isGroupCollapsed } from './uiState'

// Screen-reader wording for a badge: what the number counts, not just "(3)".
function badgeName(label: string, source: BadgeSource, count: number): string {
  switch (source) {
    case 'jobs.failed':
      return `${label}, 실패 ${count}건`
    case 'jobs.active':
      return `${label}, 진행 중 ${count}건`
    case 'jobs.review':
      return `${label}, 검토 필요 ${count}건`
    case 'notifications.unread':
      return `${label}, 읽지 않음 ${count}건`
  }
}

/**
 * The one menu path that is "current": the exact match, else the closest menu ancestor
 * (so /posts/7/edit keeps "/posts" lit). Never more than one.
 */
function currentMenuPath(paths: string[], pathname: string): { path: string; exact: boolean } | null {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (paths.includes(clean)) return { path: clean, exact: true }
  // Section tab pages (/posts/drafts, /jobs/12 ...) light their section's entry (MODULE_CONTRACTS 11.4).
  const viaSection = sectionMenuPath(clean)
  if (viaSection !== null && paths.includes(viaSection)) return { path: viaSection, exact: false }
  let best: string | null = null
  for (const p of paths) {
    if (p !== '/' && clean.startsWith(`${p}/`) && (best === null || p.length > best.length)) best = p
  }
  return best === null ? null : { path: best, exact: false }
}

interface Props {
  id: string
  sections: MenuSection[]
  badges: BadgeCounts
  collapsed: boolean
  collapsedGroups: Record<string, boolean>
  onToggleGroup: (group: string) => void
  /** Called when a menu link is activated (the shell closes its drawer). */
  onNavigate?: () => void
}

export function Sidebar({ id, sections, badges, collapsed, collapsedGroups, onToggleGroup, onNavigate }: Props) {
  const { pathname } = useLocation()
  const current = currentMenuPath(
    sections.flatMap((sec) => sec.items.map((i) => i.path)),
    pathname,
  )
  return (
    <nav id={id} className="ws-sidebar" aria-label="주 메뉴">
      {sections.length === 0 && <p className="text ws-menu-empty">표시할 메뉴가 없습니다.</p>}
      {sections.map((section) => {
        const titled = section.group === 'admin'
        const holdsCurrent = section.items.some((i) => i.path === current?.path)
        // A collapsed group never hides the page you are on.
        const groupCollapsed = titled && !holdsCurrent && isGroupCollapsed(section.group, collapsedGroups)
        const label = MENU_GROUP_LABEL[section.group]
        const listId = `${id}-${section.group}`
        return (
          <div key={section.group} className={`ws-group ws-group--${section.group}`}>
            {titled && (
              <button
                type="button"
                className="ws-group-title"
                aria-expanded={!groupCollapsed}
                aria-controls={listId}
                onClick={() => onToggleGroup(section.group)}
              >
                <span className="ws-chevron" aria-hidden="true">
                  {groupCollapsed ? '▸' : '▾'}
                </span>
                <span className="ws-group-label">{label}</span>
              </button>
            )}
            <ul id={listId} className="ws-menu" hidden={groupCollapsed} aria-label={titled ? undefined : label}>
              {section.items.map(({ route, menu, path }) => {
                const count = menu.badge ? badges[menu.badge] : undefined
                const shownCount = count !== undefined && count > 0 ? count : undefined
                const accessible =
                  shownCount !== undefined && menu.badge ? badgeName(menu.label, menu.badge, shownCount) : menu.label
                const isCurrent = current?.path === path
                return (
                  <li key={route.id}>
                    <Link
                      to={path}
                      className={`ws-link${isCurrent ? ' active' : ''}`}
                      aria-current={isCurrent ? (current?.exact ? 'page' : 'true') : undefined}
                      onClick={onNavigate}
                      aria-label={collapsed || shownCount !== undefined ? accessible : undefined}
                      title={collapsed ? accessible : undefined}
                    >
                      <Icon name={menu.icon} />
                      <span className="ws-link-label">{menu.label}</span>
                      {shownCount !== undefined && (
                        <span className="ws-count" aria-hidden={collapsed ? true : undefined}>
                          {shownCount > 99 ? '99+' : shownCount}
                        </span>
                      )}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}
