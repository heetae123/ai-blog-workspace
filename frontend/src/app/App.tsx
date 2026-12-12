import { useEffect, useMemo } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { RouterProvider } from 'react-router'
import { fetchCsrf } from '../shared/api/auth'
import { createQueryClient } from '../shared/api/queries'
import { modules } from './registry/modules'
import { createRegistry, type AppRegistry } from './registry/registry'
import { createAppRouter } from './router/createAppRouter'
import { RegistryContext } from './shell/contexts'

type AppRouter = ReturnType<typeof createAppRouter>

interface Props {
  registry?: AppRegistry
  router?: AppRouter
  queryClient?: QueryClient
}

// Built once at module load: an invalid registry throws here, so the app refuses to start.
let defaultRegistry: AppRegistry | null = null
let defaultRouter: AppRouter | null = null

function getDefaults(): { registry: AppRegistry; router: AppRouter } {
  defaultRegistry ??= createRegistry(modules)
  defaultRouter ??= createAppRouter(defaultRegistry)
  return { registry: defaultRegistry, router: defaultRouter }
}

export function App({ registry, router, queryClient }: Props = {}) {
  const resolved = useMemo(() => {
    if (registry && router) return { registry, router }
    return getDefaults()
  }, [registry, router])
  const client = useMemo(() => queryClient ?? createQueryClient(), [queryClient])

  // CSRF bootstrap at start (and again after login, see LoginPage). A failure here is retried by the login/POST flows.
  useEffect(() => {
    void fetchCsrf().catch(() => undefined)
  }, [])

  return (
    <QueryClientProvider client={client}>
      <RegistryContext.Provider value={resolved.registry}>
        <RouterProvider router={resolved.router} />
      </RegistryContext.Provider>
    </QueryClientProvider>
  )
}
