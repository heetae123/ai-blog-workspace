import { lazy, Suspense, type ComponentType } from 'react'
import { Link, useLocation } from 'react-router'
import { LoadingState, ErrorState } from '../../shared/ui/StateViews'
import { ErrorBoundary } from '../ErrorBoundary'
import { canAccess } from '../registry/registry'
import type { RouteRegistration } from '../registry/types'
import { useAuth } from '../shell/contexts'

type Page = ComponentType

const lazyCache = new WeakMap<RouteRegistration, Page>()

/**
 * One lazy component per registration. A failed import (stale chunk after a deploy, network) is dropped from
 * the cache so "다시 불러오기" in the error boundary really retries the download.
 */
function lazyPageFor(route: RouteRegistration): Page {
  let page = lazyCache.get(route)
  if (!page) {
    page = lazy(() =>
      route.load().catch((err: unknown) => {
        lazyCache.delete(route)
        throw err
      }),
    )
    lazyCache.set(route, page)
  }
  return page
}

function PageSlot({ route }: { route: RouteRegistration }) {
  const Page = lazyPageFor(route)
  return (
    <Suspense fallback={<LoadingState label="화면을 불러오는 중…" />}>
      {/* oxlint-disable-next-line react/static-components -- lazyPageFor caches one lazy component per route registration outside render */}
      <Page />
    </Suspense>
  )
}

/** Error boundary per route; it clears when the route changes. */
export function RouteHost({ route }: { route: RouteRegistration }) {
  const location = useLocation()
  return (
    <ErrorBoundary resetKey={location.pathname}>
      <PageSlot route={route} />
    </ErrorBoundary>
  )
}

/** Authenticated route: wrong role shows a 403 screen (the server still enforces permissions itself). */
export function AuthorizedRouteHost({ route }: { route: RouteRegistration }) {
  const { account } = useAuth()
  if (!canAccess(route, account.role)) {
    return (
      <div className="page">
        <ErrorState
          message="이 화면을 볼 권한이 없습니다."
          action={
            <Link className="btn btn-quiet" to="/">
              홈으로 이동
            </Link>
          }
        />
      </div>
    )
  }
  return <RouteHost route={route} />
}
