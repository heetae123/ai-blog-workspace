import { NavLink } from 'react-router'
import { useRecentPosts, type BadgeCounts } from '../../shared/api/queries'
import { MENU_GROUP_LABEL } from '../registry/validate'
import type { MenuSection } from '../registry/registry'
import { Icon } from './icons'

interface Props {
  id: string
  sections: MenuSection[]
  badges: BadgeCounts
  collapsed: boolean
  collapsedGroups: Record<string, boolean>
  /** Route id of the current page; its menu group is shown open even when it was never toggled. */
  activeRouteId: string | null
  /** `collapsed` is the state the user asked for (the opposite of what is shown now). */
  onToggleGroup: (group: string, collapsed: boolean) => void
}

/** Up to ten recently updated posts, linked to the editor. Sits under the quick links. */
function RecentPosts({ id }: { id: string }) {
  const recent = useRecentPosts()
  const titleId = `${id}-recent-title`
  return (
    <div className="ws-recent">
      <p id={titleId} className="ws-recent-title">
        최근 글
      </p>
      {recent.isError ? (
        <p className="text ws-recent-empty">최근 글을 불러오지 못했습니다.</p>
      ) : recent.data && recent.data.length === 0 ? (
        <p className="text ws-recent-empty">아직 글이 없습니다.</p>
      ) : recent.data ? (
        <ul className="ws-menu ws-recent-list" aria-labelledby={titleId}>
          {recent.data.map((post) => (
            <li key={post.id}>
              <NavLink to={`/posts/${encodeURIComponent(post.id)}/edit`} className="ws-link ws-recent-link" title={post.title || '제목 없음'}>
                <span className="ws-link-label">{post.title || '제목 없음'}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export function Sidebar({ id, sections, badges, collapsed, collapsedGroups, activeRouteId, onToggleGroup }: Props) {
  return (
    <nav id={id} className="ws-sidebar" aria-label="주 메뉴">
      {sections.length === 0 && <p className="text ws-menu-empty">표시할 메뉴가 없습니다.</p>}
      {sections.map((section) => {
        const isQuick = section.group === 'quick'
        // Untouched groups start closed, except the one holding the current page; an explicit choice always wins.
        const holdsActive = activeRouteId !== null && section.items.some((item) => item.route.id === activeRouteId)
        const explicit = collapsedGroups[section.group]
        const groupCollapsed = !isQuick && (explicit !== undefined ? explicit : !holdsActive)
        const label = MENU_GROUP_LABEL[section.group]
        const listId = `${id}-${section.group}`
        return (
          <div key={section.group} className="ws-group">
            {!isQuick && (
              <button
                type="button"
                className="ws-group-title"
                aria-expanded={!groupCollapsed}
                aria-controls={listId}
                onClick={() => onToggleGroup(section.group, !groupCollapsed)}
              >
                <span className="ws-chevron" aria-hidden="true">
                  {groupCollapsed ? '▸' : '▾'}
                </span>
                <span className="ws-group-label">{label}</span>
              </button>
            )}
            <ul id={listId} className="ws-menu" hidden={groupCollapsed} aria-label={isQuick ? label : undefined}>
              {section.items.map(({ route, menu, path }) => {
                const count = menu.badge ? badges[menu.badge] : undefined
                const shownCount = count !== undefined && count > 0 ? count : undefined
                const accessible = shownCount !== undefined ? `${menu.label} (${shownCount})` : menu.label
                return (
                  <li key={route.id}>
                    <NavLink
                      to={path}
                      end={path === '/'}
                      className={menu.icon === 'new-post' ? 'ws-link ws-link-cta' : 'ws-link'}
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
                    </NavLink>
                  </li>
                )
              })}
            </ul>
            {isQuick && <RecentPosts id={id} />}
          </div>
        )
      })}
    </nav>
  )
}
