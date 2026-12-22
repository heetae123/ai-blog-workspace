import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useBlocker, useLocation, useMatches, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { fetchCsrf, postLogout } from '../../shared/api/auth'
import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import { useBadgeCounts, usePreferences } from '../../shared/api/queries'
import { Banner } from '../../shared/ui/StateViews'
import { useMediaQuery } from '../../shared/ui/useMediaQuery'
import { buildMenu } from '../registry/registry'
import type { NavigationGuard, WorkspaceContext } from '../registry/types'
import type { RouteHandle } from '../router/createAppRouter'
import { useAuth, useRegistry, WorkspaceCtx } from './contexts'
import { MenuIcon, SearchIcon } from './icons'
import { LeaveDialog } from './LeaveDialog'
import { RightPanel } from './RightPanel'
import { SectionTabs } from './SectionTabs'
import { Sidebar } from './Sidebar'
import { clampPanelWidth, loadUiState, PANEL_DEFAULT, saveUiState, type UiState } from './uiState'


type PendingAction = { run: () => void | Promise<void> }

function currentRouteId(matches: ReturnType<typeof useMatches>): string | null {
  for (let i = matches.length - 1; i >= 0; i--) {
    const handle = matches[i].handle as RouteHandle | undefined
    if (handle?.routeId) return handle.routeId
  }
  return null
}

/** Applies the account's theme and font size to the document (defaults when the request failed). */
function usePreferenceEffects() {
  const prefs = usePreferences()
  const theme = prefs.data?.theme
  const scale = prefs.data?.font_scale
  useEffect(() => {
    const root = document.documentElement
    if (theme && theme !== 'system') root.dataset.theme = theme
    else delete root.dataset.theme
    if (scale && scale !== 1) root.style.fontSize = `${Math.round(scale * 100)}%`
    else root.style.removeProperty('font-size')
    return () => {
      delete root.dataset.theme
      root.style.removeProperty('font-size')
    }
  }, [theme, scale])
}

export function Shell() {
  const registry = useRegistry()
  const { account, sessionExpired } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const matches = useMatches()
  const sidebarId = useId()
  usePreferenceEffects()

  // ---- LocalStorage UI state (per account) ----
  const [ui, setUi] = useState<UiState>(() => loadUiState(account.id))
  const updateUi = useCallback(
    (fn: (s: UiState) => UiState) => {
      setUi((prev) => {
        const next = fn(prev)
        saveUiState(account.id, next)
        return next
      })
    },
    [account.id],
  )

  // ---- unsaved-change guard ----
  const guardRef = useRef<NavigationGuard | null>(null)
  const bypassRef = useRef(false)
  const [guardView, setGuardView] = useState<NavigationGuard | null>(null)
  const dirty = guardView?.dirty === true
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const setNavigationGuard = useCallback((guard: NavigationGuard | null) => {
    guardRef.current = guard
    setGuardView(guard)
  }, [])

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !bypassRef.current && guardRef.current?.dirty === true && currentLocation.pathname !== nextLocation.pathname,
  )

  useEffect(() => {
    bypassRef.current = false
  }, [location.key])

  useEffect(() => {
    if (!dirty) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const runGuarded = useCallback((action: () => void | Promise<void>) => {
    if (guardRef.current?.dirty) setPendingAction({ run: action })
    else void action()
  }, [])

  // ---- notices (logout failure, ...) ----
  const [notice, setNotice] = useState<string | null>(null)

  const logout = useCallback(async () => {
    bypassRef.current = true
    try {
      await postLogout()
    } catch (err) {
      // 401: the session is already gone, which is what the user wanted (S1 review L-9).
      if (!(err instanceof ApiError && err.status === 401)) {
        bypassRef.current = false
        setNotice(`로그아웃하지 못했습니다. ${errorMessage(err)}`)
        return
      }
    }
    guardRef.current = null
    void navigate('/login', { replace: true })
    queryClient.cancelQueries()
    setTimeout(() => queryClient.clear(), 0)
    void fetchCsrf().catch(() => undefined)
  }, [navigate, queryClient])

  // Session ended while the page was open: go to /login through the same leave guard.
  // The cache is dropped only when the shell really goes away (a guarded leave may still be pending),
  // so the next account on this browser never sees the previous one's data (S1 review L-9).
  const expiredRef = useRef(false)
  useEffect(() => {
    expiredRef.current = sessionExpired
    if (sessionExpired) void navigate('/login', { replace: true })
  }, [sessionExpired, navigate])
  useEffect(
    () => () => {
      if (expiredRef.current) {
        void queryClient.cancelQueries()
        setTimeout(() => {
          // Everything of the old account goes; /auth/me is reset (not removed) so the login gate refetches it.
          queryClient.removeQueries({ predicate: (q) => !(q.queryKey[0] === 'auth' && q.queryKey[1] === 'me') })
          void queryClient.resetQueries({ queryKey: ['auth', 'me'] })
        }, 0)
      }
    },
    [queryClient],
  )

  // ---- menu, badges ----
  const sections = useMemo(() => buildMenu(registry, account.role), [registry, account.role])
  const badges = useBadgeCounts(true)
  // Preferences "작업 알림 받기" off: notifications are still stored, only the header/menu count is hidden (contract 20.6).
  const notifyOn = usePreferences().data?.notifications !== false
  const unread = notifyOn ? badges['notifications.unread'] : undefined
  const menuBadges = useMemo(() => (notifyOn ? badges : { ...badges, 'notifications.unread': undefined }), [badges, notifyOn])

  // ---- drawer (<= 768px) and desktop collapse ----
  // The drawer belongs to the page it was opened on: navigating closes it.
  const [drawerAt, setDrawerAt] = useState<string | null>(null)
  const drawerOpen = drawerAt === location.pathname
  const setDrawerOpen = useCallback((open: boolean) => setDrawerAt(open ? location.pathname : null), [location.pathname])
  // Opening moves focus into the drawer (it covers the page); closing by hand gives it back to the button that opened it.
  const openMenu = useCallback(() => {
    setDrawerOpen(true)
    afterPaint(() => document.querySelector<HTMLElement>('.ws-drawer-close')?.focus())
  }, [setDrawerOpen])
  const closeMenu = useCallback(() => {
    setDrawerOpen(false)
    afterPaint(() => document.querySelector<HTMLElement>('[data-menu-opener]')?.focus())
  }, [setDrawerOpen])
  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [drawerOpen, closeMenu])

  // ---- post search (A01-R03) ----
  // The one search field lives in the sidebar: show it first (drawer on phones, expanded menu on wide screens), then focus it.
  const isPhone = useMediaQuery('(max-width: 768px)')
  const openSearch = useCallback(() => {
    if (isPhone) setDrawerOpen(true)
    else updateUi((s) => (s.sidebarCollapsed ? { ...s, sidebarCollapsed: false } : s))
    afterPaint(() => {
      const input = document.querySelector<HTMLInputElement>('#ws-search input')
      input?.focus()
      input?.select()
    })
  }, [isPhone, setDrawerOpen, updateUi])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        openSearch()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [openSearch])

  // ---- right panel ----
  const routeId = currentRouteId(matches)
  const route = routeId ? registry.routeById.get(routeId) : undefined
  const panelReg = route?.layout === 'workspace' ? route.rightPanel : undefined
  // Below 1025px the panel is an overlay over the page (shell.css), so it starts closed there unless the
  // user opened it before (E2E-D6: the editor's panel covered its own toolbar on phones).
  const panelOverlay = useMediaQuery('(max-width: 1024px)')
  const panelState =
    routeId && panelReg
      ? (ui.panels[routeId] ?? { open: panelReg.defaultOpen && !panelOverlay, width: PANEL_DEFAULT })
      : null
  const [payloadBox, setPayloadBox] = useState<{ routeId: string | null; value: unknown }>({ routeId: null, value: undefined })
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (!routeId) return
      updateUi((s) => ({ ...s, panels: { ...s.panels, [routeId]: { width: s.panels[routeId]?.width ?? PANEL_DEFAULT, open } } }))
      // Over the page (narrow screens) the panel takes focus, and closing gives it back to the button that opens it.
      if (panelOverlay) afterPaint(() => document.querySelector<HTMLElement>(open ? '.ws-panel-close' : '[data-panel-opener]')?.focus())
    },
    [routeId, updateUi, panelOverlay],
  )
  const setPanelWidth = useCallback(
    (width: number) => {
      if (!routeId) return
      updateUi((s) => ({
        ...s,
        panels: { ...s.panels, [routeId]: { open: s.panels[routeId]?.open ?? true, width: clampPanelWidth(width) } },
      }))
    },
    [routeId, updateUi],
  )
  const setPayload = useCallback((value: unknown) => setPayloadBox({ routeId, value }), [routeId])

  const workspace = useMemo<WorkspaceContext>(
    () => ({
      setNavigationGuard,
      openMenu,
      rightPanel: {
        available: panelReg !== undefined,
        open: panelState?.open ?? false,
        setOpen: setPanelOpen,
        setPayload,
      },
    }),
    [setNavigationGuard, openMenu, panelReg, panelState?.open, setPanelOpen, setPayload],
  )

  const notificationsRoute = registry.routeById.get('a11.notifications')
  const postsRoute = registry.routeById.get('a03.posts')
  const leaving = pendingAction !== null || blocker.state === 'blocked'

  const finishLeave = () => {
    bypassRef.current = true
    if (pendingAction) {
      const { run } = pendingAction
      setPendingAction(null)
      void run()
    } else if (blocker.state === 'blocked') {
      blocker.proceed()
    }
  }
  const stay = () => {
    setPendingAction(null)
    if (blocker.state === 'blocked') blocker.reset()
  }

  return (
    <WorkspaceCtx.Provider value={workspace}>
      <div className={`ws${ui.sidebarCollapsed ? ' ws--collapsed' : ''}${drawerOpen ? ' ws--drawer-open' : ''}${route?.ownBar ? ' ws--own-bar' : ''}`}>
        <a className="skip-link" href="#main">
          본문으로 건너뛰기
        </a>
        {/* Phones only (shell.css). A page with its own bar (the editor) shows the menu button there instead. */}
        {!route?.ownBar && (
          <header className="ws-header">
            <button type="button" className="btn btn-quiet btn-icon" data-menu-opener aria-label="메뉴 열기" aria-expanded={drawerOpen} aria-controls={sidebarId} onClick={openMenu}>
              <MenuIcon />
            </button>
            <span className="ws-header-title">AI Blog Workspace</span>
            {unread !== undefined && unread > 0 &&
              (notificationsRoute ? (
                <Link className="btn btn-quiet ws-notify-link" to={notificationsRoute.path} aria-label={`읽지 않은 알림 ${unread}개, 알림 보기`}>
                  <span className="ws-count">{unread > 99 ? '99+' : unread}</span>
                </Link>
              ) : (
                <span className="ws-count" role="img" aria-label={`읽지 않은 알림 ${unread}개`}>
                  {unread > 99 ? '99+' : unread}
                </span>
              ))}
            {postsRoute && (
              <button type="button" className="btn btn-quiet btn-icon" aria-label="글 검색 열기" onClick={openSearch}>
                <SearchIcon />
              </button>
            )}
          </header>
        )}
        <div className="ws-body">
          <Sidebar
            id={sidebarId}
            sections={sections}
            badges={menuBadges}
            account={account}
            postsPath={postsRoute?.path ?? null}
            collapsed={ui.sidebarCollapsed}
            drawerOpen={drawerOpen}
            collapsedGroups={ui.collapsedGroups}
            onToggleGroup={(g, nextCollapsed) => updateUi((s) => ({ ...s, collapsedGroups: { ...s.collapsedGroups, [g]: nextCollapsed } }))}
            onToggleCollapsed={() => updateUi((s) => ({ ...s, sidebarCollapsed: !s.sidebarCollapsed }))}
            onCloseDrawer={closeMenu}
            onNavigate={() => setDrawerOpen(false)}
            onOpenSearch={openSearch}
            onLogout={() => runGuarded(logout)}
          />
          {drawerOpen && <button type="button" className="ws-backdrop" aria-label="메뉴 닫기" tabIndex={-1} onClick={closeMenu} />}
          <main id="main" className="ws-main" tabIndex={-1} inert={drawerOpen}>
            {notice && (
              <Banner kind="error" onDismiss={() => setNotice(null)}>
                {notice}
              </Banner>
            )}
            {panelReg && panelState && !panelState.open && !panelReg.openFromPage && (
              <div className="ws-panel-open-row">
                <button type="button" className="btn btn-quiet" data-panel-opener onClick={() => setPanelOpen(true)}>
                  {panelReg.title} 열기
                </button>
              </div>
            )}
            <SectionTabs pathname={location.pathname} />
            <Outlet />
          </main>
          {panelReg && panelState?.open && routeId && (
            <RightPanel
              routeId={routeId}
              registration={panelReg}
              payload={payloadBox.routeId === routeId ? payloadBox.value : undefined}
              width={panelState.width}
              onWidth={setPanelWidth}
              onClose={() => setPanelOpen(false)}
            />
          )}
        </div>
        {leaving && guardView && <LeaveDialog guard={guardView} onLeave={finishLeave} onStay={stay} />}
      </div>
    </WorkspaceCtx.Provider>
  )
}

/** Runs after React has committed and the browser has painted (a closed drawer cannot take focus before that). */
function afterPaint(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn))
}
