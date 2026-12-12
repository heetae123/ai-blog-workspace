import { useRef } from 'react'
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router'
import { ApiError } from '../../shared/api/client'
import { isAuthRequired, useMe } from '../../shared/api/queries'
import { safeInternalPath } from '../../shared/navigation'
import { ErrorState, LoadingState } from '../../shared/ui/StateViews'
import type { Account } from '../../shared/api/models'
import { AuthContext } from '../shell/contexts'

function FullPage({ children }: { children: React.ReactNode }) {
  return <div className="fullpage">{children}</div>
}

function loginPathFor(pathname: string, search: string): string {
  const next = `${pathname}${search}`
  return next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`
}

/** Needs GET /auth/me 200. 401 on first load -> /login. A 401 after a successful load = session expired (shell redirects, guarded). */
export function AuthGate({ children }: { children?: React.ReactNode }) {
  const me = useMe()
  const location = useLocation()
  const lastAccount = useRef<Account | null>(null)
  // oxlint-disable-next-line react/refs -- keeps the last loaded account so a failed refetch does not unmount the app; the ref is only a fallback
  if (me.data) lastAccount.current = me.data
  // oxlint-disable-next-line react/refs -- keeps the last loaded account so a failed refetch does not unmount the app; the ref is only a fallback
  const account = me.data ?? lastAccount.current

  // oxlint-disable-next-line react/refs -- keeps the last loaded account so a failed refetch does not unmount the app; the ref is only a fallback
  if (!account) {
    if (me.isError && me.error instanceof ApiError && me.error.status === 401) {
      return <Navigate to={loginPathFor(location.pathname, location.search)} replace />
    }
    if (me.isError) {
      return (
        <FullPage>
          <ErrorState error={me.error} message="로그인 상태를 확인하지 못했습니다." onRetry={() => void me.refetch()} />
        </FullPage>
      )
    }
    return (
      <FullPage>
        <LoadingState label="로그인 상태를 확인하는 중…" />
      </FullPage>
    )
  }
  const sessionExpired = me.isError && isAuthRequired(me.error)
  return <AuthContext.Provider value={{ account, sessionExpired }}>{children ?? <Outlet />}</AuthContext.Provider>
}

/** Login-only screens: a logged-in user is sent home. A stale user whose last check returned 401 counts as logged out. */
export function AnonymousGate({ children }: { children: React.ReactNode }) {
  const me = useMe()
  const [params] = useSearchParams()
  const unauthenticated = me.isError && me.error instanceof ApiError && me.error.status === 401
  if (unauthenticated) return <>{children}</>
  if (me.data) return <Navigate to={safeInternalPath(params.get('next'))} replace />
  if (me.isError) {
    return (
      <FullPage>
        <ErrorState error={me.error} message="로그인 상태를 확인하지 못했습니다." onRetry={() => void me.refetch()} />
      </FullPage>
    )
  }
  return (
    <FullPage>
      <LoadingState label="불러오는 중…" />
    </FullPage>
  )
}
