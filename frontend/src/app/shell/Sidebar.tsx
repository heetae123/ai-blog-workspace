import { NavLink } from 'react-router'
import type { BadgeCounts } from '../../shared/api/queries'
import { MENU_GROUP_LABEL } from '../registry/validate'
import type { MenuSection } from '../registry/registry'
import { Icon } from './icons'

interface Props {
  id: string
  sections: MenuSection[]
  badges: BadgeCounts
  collapsed: boolean
  collapsedGroups: Record<string, boolean>
  onToggleGroup: (group: string) => void
}

export function Sidebar({ id, sections, badges, collapsed, collapsedGroups, onToggleGroup }: Props) {
  return (
    <nav id={id} className="ws-sidebar" aria-label="주 메뉴">
      {sections.length === 0 && <p className="text ws-menu-empty">표시할 메뉴가 없습니다.</p>}
      {sections.map((section) => {
        const isQuick = section.group === 'quick'
        const groupCollapsed = !isQuick && collapsedGroups[section.group] === true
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
                onClick={() => onToggleGroup(section.group)}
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
          </div>
        )
      })}
    </nav>
  )
}
