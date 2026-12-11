import { createBrowserRouter, createMemoryRouter, type RouteObject } from 'react-router'
import type { AppRegistry } from '../registry/registry'
import type { RouteRegistration } from '../registry/types'
import { Shell } from '../shell/Shell'
import { AnonymousGate, AuthGate } from './AuthGate'
import { AuthorizedRouteHost, RouteHost } from './RouteHost'

export interface RouteHandle {
  routeId: string
}

function toObject(route: RouteRegistration, element: React.ReactNode): RouteObject {
  const handle: RouteHandle = { routeId: route.id }
  return { path: route.path, element, handle }
}

/** Routes from the registry: authenticated pages inside the shell, bare pages, anonymous pages. */
export function buildRouteObjects(registry: AppRegistry): RouteObject[] {
  const authed = registry.routes.filter((r) => r.access === 'authenticated')
  const workspace = authed.filter((r) => r.layout === 'workspace')
  const bare = authed.filter((r) => r.layout === 'bare')
  const anonymous = registry.routes.filter((r) => r.access === 'anonymous')
  return [
    {
      element: <AuthGate />,
      children: [
        { element: <Shell />, children: workspace.map((r) => toObject(r, <AuthorizedRouteHost route={r} />)) },
        ...bare.map((r) => toObject(r, <AuthorizedRouteHost route={r} />)),
      ],
    },
    ...anonymous.map((r) =>
      toObject(
        r,
        <AnonymousGate>
          <RouteHost route={r} />
        </AnonymousGate>,
      ),
    ),
  ]
}

export function createAppRouter(registry: AppRegistry) {
  return createBrowserRouter(buildRouteObjects(registry))
}

export function createTestRouter(registry: AppRegistry, initialEntries: string[]) {
  return createMemoryRouter(buildRouteObjects(registry), { initialEntries })
}
