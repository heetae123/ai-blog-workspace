import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useBlocker, useLocation, useMatches, useNavigate, useNavigationType } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { fetchCsrf, postLogout } from '../../shared/api/auth'
import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import { useBadgeCounts, usePreferences } from '../../shared/api/queries'
import { Banner } from '../../shared/ui/StateViews'
import { buildMenu } from '../registry/registry'
import type { NavigationGuard, WorkspaceContext } from '../registry/types'
import type { RouteHandle } from '../router/createAppRouter'
import { useAuth, useRegistry, WorkspaceCtx } from './contexts'
import { MenuIcon } from './icons'
import { LeaveDialog } from './LeaveDialog'
import { RightPanel } from './RightPanel'
import { SectionTabs } from './SectionTabs'
import { Sidebar } from './Sidebar'
import { clampPanelWidth, isGroupCollapsed, loadUiState, PANEL_DEFAULT, saveUiState, type UiState } from './uiState'

const APP_TITLE = 'AI Blog Workspace'
const ROLE_LABEL = { ADMIN: '관리자', USER: '일반 사용자' } as const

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
  const navType = useNavigationType()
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
  const unread = badges['notifications.unread']

  // ---- drawer (<= 768px) and desktop collapse ----
  // The drawer belongs to the page it was opened on: navigating closes it.
  const [drawerAt, setDrawerAt] = useState<string | null>(null)
  const drawerOpen = drawerAt === location.pathname
  const setDrawerOpen = useCallback((open: boolean) => setDrawerAt(open ? location.pathname : null), [location.pathname])
  const drawerBtnRef = useRef<HTMLButtonElement>(null)
  const drawerOpenedAt = useRef<string | null>(null)
  const wasDrawerOpen = useRef(false)
  // Opening moves focus into the drawer; closing in place (Escape, backdrop, toggle, same-page link) gives it
  // back to the toggle. A close caused by navigating is left to the route-change focus move (main).
  useEffect(() => {
    if (drawerOpen) {
      wasDrawerOpen.current = true
      drawerOpenedAt.current = location.pathname
      document.getElementById(sidebarId)?.querySelector<HTMLElement>('a[href]')?.focus()
      return
    }
    if (wasDrawerOpen.current) {
      wasDrawerOpen.current = false
      if (drawerOpenedAt.current === location.pathname) drawerBtnRef.current?.focus()
    }
  }, [drawerOpen, location.pathname, sidebarId])
  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [drawerOpen, setDrawerOpen])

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
  const panelOpen = panelState?.open ?? false
  const panelBtnRef = useRef<HTMLButtonElement>(null)
  const panelHeadingRef = useRef<HTMLHeadingElement>(null)
  const prevPanel = useRef<{ routeId: string | null; open: boolean } | null>(null)
  // A user-driven open moves focus into the panel; a close returns it to the "열기" button.
  // The first render and route changes do not move focus.
  useEffect(() => {
    const prev = prevPanel.current
    prevPanel.current = { routeId, open: panelOpen }
    if (!prev || prev.routeId !== routeId || prev.open === panelOpen) return
    if (panelOpen) panelHeadingRef.current?.focus()
    else panelBtnRef.current?.focus()
  }, [routeId, panelOpen])
  const [payloadBox, setPayloadBox] = useState<{ routeId: string | null; value: unknown }>({ routeId: null, value: undefined })
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (!routeId) return
      updateUi((s) => ({ ...s, panels: { ...s.panels, [routeId]: { width: s.panels[routeId]?.width ?? PANEL_DEFAULT, open } } }))
    },
    [routeId, updateUi],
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
      rightPanel: {
        available: panelReg !== undefined,
        open: panelState?.open ?? false,
        setOpen: setPanelOpen,
        setPayload,
      },
    }),
    [setNavigationGuard, panelReg, panelState?.open, setPanelOpen, setPayload],
  )

  // ---- route change: tab title, focus, announcement ----
  const mainRef = useRef<HTMLElement>(null)
  const liveRef = useRef<HTMLDivElement>(null)
  const prevNav = useRef<{ pathname: string; routeId: string | null } | null>(null)
  const pathname = location.pathname
  const menuLabel = route?.menu?.label
  useEffect(() => {
    const prev = prevNav.current
    prevNav.current = { pathname, routeId }
    const changed = prev !== null && prev.pathname !== pathname
    const apply = (label: string | null | undefined, announce: boolean) => {
      const title = label ? `${label} · ${APP_TITLE}` : APP_TITLE
      document.title = title
      if (announce && liveRef.current) liveRef.current.textContent = title
    }
    let cleanup: (() => void) | undefined
    if (menuLabel) apply(menuLabel, changed)
    else {
      // No menu entry (e.g. /posts/7): use the page's own h1 once it has rendered.
      const readH1 = () => mainRef.current?.querySelector('h1')?.textContent?.trim() || null
      const h1 = readH1()
      if (h1) apply(h1, changed)
      else {
        document.title = APP_TITLE
        const main = mainRef.current
        const done = (label: string | null) => {
          observer?.disconnect()
          clearTimeout(timer)
          apply(label, changed)
        }
        const observer = main
          ? new MutationObserver(() => {
              const found = readH1()
              if (found) done(found)
            })
          : undefined
        if (main) observer?.observe(main, { childList: true, subtree: true, characterData: true })
        const timer = setTimeout(() => done(null), 3000)
        cleanup = () => {
          observer?.disconnect()
          clearTimeout(timer)
        }
      }
    }
    if (changed) {
      // The editor swaps /posts/new for /posts/:id/edit by replace after the first save; that must not pull focus away.
      const sameModule = prev.routeId !== null && routeId !== null && prev.routeId.split('.')[0] === routeId.split('.')[0]
      const el = document.activeElement
      const typing =
        el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
      if (!(navType === 'REPLACE' && sameModule) && !typing) mainRef.current?.focus({ preventScroll: true })
    }
    return cleanup
  }, [pathname, routeId, menuLabel, navType])

  const overlayPanelOpen = panelOverlay && panelOpen
  useEffect(() => {
    if (!overlayPanelOpen || drawerOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) setPanelOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [overlayPanelOpen, drawerOpen, setPanelOpen])

  const settingsRoute = registry.routeById.get('a10.account')
  const notificationsRoute = registry.routeById.get('a11.notifications')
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
      <div className={`ws${ui.sidebarCollapsed ? ' ws--collapsed' : ''}${drawerOpen ? ' ws--drawer-open' : ''}`}>
        <div ref={liveRef} className="ws-sr-only" role="status" aria-live="polite" aria-atomic="true" />
        <a className="skip-link" href="#main" inert={drawerOpen || undefined}>
          본문으로 건너뛰기
        </a>
        <header className="ws-header">
          <button
            ref={drawerBtnRef}
            type="button"
            className="btn btn-quiet btn-icon ws-drawer-btn"
            aria-label={drawerOpen ? '메뉴 닫기' : '메뉴 열기'}
            aria-expanded={drawerOpen}
            aria-controls={sidebarId}
            onClick={() => setDrawerOpen(!drawerOpen)}
          >
            <MenuIcon />
          </button>
          <button
            type="button"
            className="btn btn-quiet btn-icon ws-collapse-btn"
            aria-label={ui.sidebarCollapsed ? '메뉴 펼치기' : '메뉴 접기'}
            aria-expanded={!ui.sidebarCollapsed}
            aria-controls={sidebarId}
            onClick={() => updateUi((s) => ({ ...s, sidebarCollapsed: !s.sidebarCollapsed }))}
          >
            <MenuIcon />
          </button>
          <Link className="ws-brand" to="/" inert={drawerOpen || undefined}>
            AI Blog Workspace
          </Link>
          <div className="ws-header-end" inert={drawerOpen || undefined}>
            {unread !== undefined && unread > 0 &&
              (notificationsRoute ? (
                <Link
                  className="btn btn-quiet ws-notify-link"
                  to={notificationsRoute.path}
                  aria-label={`읽지 않은 알림 ${unread}개, 알림 보기`}
                >
                  <span className="ws-notify-label">알림</span> <span className="ws-count">{unread > 99 ? '99+' : unread}</span>
                </Link>
              ) : (
                <span className="ws-count ws-count-header" aria-label={`읽지 않은 알림 ${unread}개`}>
                  알림 {unread > 99 ? '99+' : unread}
                </span>
              ))}
            {settingsRoute && (
              <Link className="btn btn-quiet" to={settingsRoute.path}>
                설정
              </Link>
            )}
            <span className="ws-account" title={account.email}>
              <span className="ws-account-email">{account.email}</span>
              <span className="ws-account-role">{ROLE_LABEL[account.role]}</span>
            </span>
            <button type="button" className="btn btn-quiet" onClick={() => runGuarded(logout)}>
              로그아웃
            </button>
          </div>
        </header>
        <div className="ws-body">
          <Sidebar
            id={sidebarId}
            sections={sections}
            badges={badges}
            collapsed={ui.sidebarCollapsed}
            collapsedGroups={ui.collapsedGroups}
            onNavigate={() => setDrawerOpen(false)}
            onToggleGroup={(g) =>
              updateUi((s) => ({ ...s, collapsedGroups: { ...s.collapsedGroups, [g]: !isGroupCollapsed(g, s.collapsedGroups) } }))
            }
          />
          {drawerOpen && <button type="button" className="ws-backdrop" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => setDrawerOpen(false)} />}
          <main
            ref={mainRef}
            id="main"
            className="ws-main"
            tabIndex={-1}
            inert={drawerOpen || overlayPanelOpen ? true : undefined}
          >
            {notice && (
              <Banner kind="error" onDismiss={() => setNotice(null)}>
                {notice}
              </Banner>
            )}
            {panelReg && panelState && !panelState.open && (
              <div className="ws-panel-open-row">
                <button ref={panelBtnRef} type="button" className="btn btn-quiet" onClick={() => setPanelOpen(true)}>
                  {panelReg.title} 열기
                </button>
              </div>
            )}
            <SectionTabs pathname={pathname} />
            <Outlet />
          </main>
          {panelReg && panelState?.open && routeId && (
            <RightPanel
              routeId={routeId}
              registration={panelReg}
              headingRef={panelHeadingRef}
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

/** Whether a CSS media query matches now; follows changes. False where matchMedia is missing (tests). */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])
  return matches
}
