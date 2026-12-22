import { Link } from 'react-router'
import type { MenuItem } from '../registry/registry'
import { Icon, MenuIcon } from './icons'

/** The menu entries used most, within reach of the thumb. An entry whose screen is not registered is left out. */
const TAB_PATHS = ['/', '/posts', '/posts/new', '/publish/github']

interface Props {
  items: readonly MenuItem[]
  /** Path of the menu entry this page belongs to. */
  current: { path: string; exact: boolean } | null
  unread: number | undefined
  menuOpen: boolean
  menuId: string
  onOpenMenu: () => void
}

/** Phones only (shell.css): fixed tabs at the bottom. The last one opens the whole menu. */
export function BottomTabs({ items, current, unread, menuOpen, menuId, onOpenMenu }: Props) {
  const tabs = TAB_PATHS.flatMap((p) => items.find((i) => i.path === p) ?? [])
  const inTabs = tabs.some((t) => t.path === current?.path)
  const count = unread !== undefined && unread > 0 ? (unread > 99 ? '99+' : String(unread)) : null
  return (
    <nav className="ws-tabs" aria-label="빠른 메뉴" inert={menuOpen}>
      {tabs.map(({ route, menu, path }) => {
        const on = current?.path === path
        return (
          <Link key={route.id} to={path} className={`ws-tab${on ? ' is-current' : ''}`} aria-current={on ? (current?.exact ? 'page' : 'true') : undefined}>
            <Icon name={menu.icon} />
            {menu.label}
          </Link>
        )
      })}
      <button
        type="button"
        className={`ws-tab${!inTabs && current ? ' is-current' : ''}`}
        data-menu-opener
        aria-label={count ? `전체 메뉴, 읽지 않은 알림 ${count}개` : undefined}
        aria-expanded={menuOpen}
        aria-controls={menuId}
        onClick={onOpenMenu}
      >
        <MenuIcon />
        전체 메뉴
        {count && (
          <span className="ws-count" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
    </nav>
  )
}
