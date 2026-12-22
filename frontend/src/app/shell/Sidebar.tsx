import { Fragment } from 'react'
import { Link, useLocation } from 'react-router'
import { useRecentPosts, type BadgeCounts } from '../../shared/api/queries'
import { sectionMenuPath } from '../../shared/sections'
import { Glyph } from '../../shared/ui/Glyph'
import type { MenuSection } from '../registry/registry'
import type { BadgeSource, Role } from '../registry/types'
import { MENU_GROUP_LABEL } from '../registry/validate'
import { Icon, MenuIcon, SearchIcon } from './icons'
import { SidebarSearch } from './SidebarSearch'
import { isGroupCollapsed } from './uiState'

const ROLE_LABEL = { ADMIN: '관리자', USER: '일반 사용자' } as const

interface Props {
  id: string
  sections: MenuSection[]
  badges: BadgeCounts
  account: { email: string; role: Role }
  /** Where the post search and "모두 보기" go; null while the posts screen is not registered. */
  postsPath: string | null
  collapsed: boolean
  drawerOpen: boolean
  collapsedGroups: Record<string, boolean>
  /** `collapsed` is the state the user asked for (the opposite of what is shown now). */
  onToggleGroup: (group: string, collapsed: boolean) => void
  onToggleCollapsed: () => void
  onCloseDrawer: () => void
  /** A menu link was followed (the drawer closes even when the path stays the same). */
  onNavigate: () => void
  onOpenSearch: () => void
  onLogout: () => void
}

/** Screen-reader wording for a badge: what the number counts, not just "(3)". */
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

/** The one menu path that is "current": the exact match, else its section (MODULE_CONTRACTS 11.4), else the closest menu ancestor. */
function currentMenuPath(paths: string[], pathname: string): { path: string; exact: boolean } | null {
  if (paths.includes(pathname)) return { path: pathname, exact: true }
  const viaSection = sectionMenuPath(pathname)
  if (viaSection !== null && paths.includes(viaSection)) return { path: viaSection, exact: false }
  let best: string | null = null
  for (const p of paths) {
    if (p !== '/' && pathname.startsWith(`${p}/`) && (best === null || p.length > best.length)) best = p
  }
  return best === null ? null : { path: best, exact: false }
}

/** With 관리 below it the list is kept short, so that group stays in sight on an ordinary laptop screen. */
const RECENT_ABOVE_ADMIN = 5

const editPath = (postId: string) => `/posts/${encodeURIComponent(postId)}/edit`

export function Sidebar(props: Props) {
  const { id, sections, badges, account, postsPath, collapsed, drawerOpen, collapsedGroups, onToggleGroup, onToggleCollapsed, onCloseDrawer, onNavigate, onOpenSearch, onLogout } = props
  const location = useLocation()
  const pathname = location.pathname.length > 1 ? location.pathname.replace(/\/+$/, '') : location.pathname
  const recent = useRecentPosts()
  const menuCurrent = currentMenuPath(
    sections.flatMap((s) => s.items.map((i) => i.path)),
    pathname,
  )
  // A post open in the editor is marked in 최근 글; only when it is not listed there does its section light up instead.
  const recentPosts = recent.data?.slice(0, sections.some((s) => s.group === 'admin') ? RECENT_ABOVE_ADMIN : undefined)
  const inRecent = recentPosts?.some((p) => editPath(p.id) === pathname) === true
  const current = inRecent ? null : menuCurrent
  const adminSection = sections.find((s) => s.group === 'admin')
  const onAdminPage = adminSection?.items.some((i) => i.path === current?.path) === true
  // Admins have two foldable lists: on an admin page 최근 글 makes room for 관리. Everyone else just sees the list.
  const recentFoldable = adminSection !== undefined
  const recentCollapsed = recentFoldable && (collapsedGroups.recent ?? onAdminPage)

  const items = (section: MenuSection) =>
    section.items.map(({ route, menu, path }) => {
      const count = menu.badge ? badges[menu.badge] : undefined
      const shown = count !== undefined && count > 0 ? count : undefined
      const accessible = shown !== undefined && menu.badge ? badgeName(menu.label, menu.badge, shown) : menu.label
      const isCurrent = current?.path === path
      return (
        <li key={route.id}>
          <Link
            to={path}
            className={`ws-link${section.group === 'create' ? ' ws-link-cta' : ''}${isCurrent ? ' active' : ''}`}
            aria-current={isCurrent ? (current?.exact ? 'page' : 'true') : undefined}
            aria-label={collapsed || shown !== undefined ? accessible : undefined}
            title={collapsed ? accessible : undefined}
            onClick={onNavigate}
          >
            <Icon name={menu.icon} />
            <span className="ws-link-label">{menu.label}</span>
            {shown !== undefined && (
              <span className="ws-count" aria-hidden="true">
                {shown > 99 ? '99+' : shown}
              </span>
            )}
          </Link>
        </li>
      )
    })

  const heading = (key: string, label: string, folded: boolean, listId: string) => (
    <button type="button" className="ws-group-title" aria-expanded={!folded} aria-controls={listId} onClick={() => onToggleGroup(key, !folded)}>
      <Glyph name={folded ? 'chevron-right' : 'chevron-down'} />
      <span className="ws-group-label">{label}</span>
    </button>
  )

  const recentId = `${id}-recent`
  const recentList = (
    <div className="ws-group ws-group--recent">
      <div className="ws-recent-head">
        {recentFoldable ? heading('recent', '최근 글', recentCollapsed, recentId) : <p className="ws-recent-title">최근 글</p>}
        {postsPath && !recentCollapsed && recent.data && recent.data.length > 0 && (
          <Link className="ws-recent-all" to={postsPath} aria-label="최근 글 모두 보기" onClick={onNavigate}>
            모두 보기
          </Link>
        )}
      </div>
      <div id={recentId} hidden={recentCollapsed}>
        {recent.isError ? (
          <p className="text ws-recent-empty">최근 글을 불러오지 못했습니다.</p>
        ) : recent.data && recent.data.length === 0 ? (
          <p className="text ws-recent-empty">아직 글이 없습니다.</p>
        ) : recent.data ? (
          <ul className="ws-menu ws-recent-list" aria-label="최근 글">
            {recentPosts?.map((post) => {
              const to = editPath(post.id)
              const title = post.title || '제목 없음'
              return (
                <li key={post.id}>
                  <Link to={to} className={`ws-link ws-recent-link${to === pathname ? ' active' : ''}`} aria-current={to === pathname ? 'page' : undefined} title={title} onClick={onNavigate}>
                    <span className="ws-link-label">{title}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        ) : null}
      </div>
    </div>
  )

  const create = sections.filter((s) => s.group === 'create')
  const rest = sections.filter((s) => s.group !== 'create' && s.group !== 'admin')
  const adminFolded = adminSection !== undefined && !onAdminPage && isGroupCollapsed('admin', collapsedGroups)
  const adminId = `${id}-admin`

  return (
    <div id={id} className="ws-sidebar">
      <div className="ws-brand-row">
        <Link className="ws-brand" to="/" onClick={onNavigate}>
          AI Blog Workspace
        </Link>
        <button type="button" className="ws-side-btn ws-collapse-btn" aria-label={collapsed ? '메뉴 펼치기' : '메뉴 접기'} aria-expanded={!collapsed} aria-controls={id} onClick={onToggleCollapsed}>
          <MenuIcon />
        </button>
        {drawerOpen && (
          <button type="button" className="ws-side-btn ws-drawer-close" aria-label="메뉴 닫기" onClick={onCloseDrawer}>
            <Glyph name="close" size={22} />
          </button>
        )}
      </div>
      <nav className="ws-nav" aria-label="주 메뉴">
        {sections.length === 0 && <p className="text ws-menu-empty">표시할 메뉴가 없습니다.</p>}
        {create.map((s) => (
          <div key={s.group} className="ws-group ws-group--create">
            <ul className="ws-menu" aria-label={MENU_GROUP_LABEL[s.group]}>
              {items(s)}
            </ul>
          </div>
        ))}
        {postsPath && (
          <Fragment>
            <SidebarSearch path={postsPath} onDone={onNavigate} />
            <button type="button" className="ws-side-btn ws-rail-search" aria-label="글 검색 열기" title="글 검색" onClick={onOpenSearch}>
              <SearchIcon />
            </button>
          </Fragment>
        )}
        <div className="ws-nav-scroll">
          {rest.map((s) => (
            <div key={s.group} className={`ws-group ws-group--${s.group}`}>
              <ul className="ws-menu" aria-label={MENU_GROUP_LABEL[s.group]}>
                {items(s)}
              </ul>
            </div>
          ))}
          {recentList}
          {adminSection && (
            <div className="ws-group ws-group--admin">
              {heading('admin', MENU_GROUP_LABEL.admin, adminFolded, adminId)}
              <ul id={adminId} className="ws-menu" hidden={adminFolded} aria-label={MENU_GROUP_LABEL.admin}>
                {items(adminSection)}
              </ul>
            </div>
          )}
        </div>
      </nav>
      <div className="ws-me">
        <span className="ws-account" title={account.email}>
          <span className="ws-account-email">{account.email}</span>
          <span className="ws-account-role">{ROLE_LABEL[account.role]}</span>
        </span>
        <button type="button" className="ws-logout" onClick={onLogout} title={collapsed ? '로그아웃' : undefined}>
          <Glyph name="logout" />
          <span className="ws-logout-label">로그아웃</span>
        </button>
      </div>
    </div>
  )
}
