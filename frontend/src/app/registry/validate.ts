import type {
  MenuGroup,
  ModuleRegistration,
  RegistryIssue,
  RouteRegistration,
  ValidateRegistry,
} from './types'

export const MENU_GROUP_ORDER: readonly MenuGroup[] = ['create', 'main', 'personal', 'admin']

// MODULE_CONTRACTS 11.4. Only "admin" shows its label as a (collapsible) heading; the others are labelled lists.
export const MENU_GROUP_LABEL: Record<MenuGroup, string> = {
  create: '만들기',
  main: '주 메뉴',
  personal: '내 계정',
  admin: '관리',
}

const ROUTE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// "/", "/posts", "/posts/:postId/edit"; no query, hash, empty or trailing-slash segments. "*" is the catch-all.
const PATH_SEGMENT = /^(?::[A-Za-z][A-Za-z0-9]*|[A-Za-z0-9\-._~]+)$/

function pathIssue(path: string): string | null {
  if (path === '*') return null
  if (!path.startsWith('/')) return 'path must start with "/" (or be "*")'
  if (path === '/') return null
  const segments = path.slice(1).split('/')
  for (const s of segments) {
    if (!PATH_SEGMENT.test(s)) return `invalid path segment "${s}"`
  }
  return null
}

function hasParam(path: string): boolean {
  return path === '*' || path.split('/').some((s) => s.startsWith(':'))
}

/** Pure check of the registration list (MODULE_CONTRACTS.md section 11). The app refuses to start on any issue. */
export const validateRegistry: ValidateRegistry = (modules) => {
  const issues: RegistryIssue[] = []
  const moduleIds = new Set<string>()
  const routeIds = new Map<string, string>()
  const paths = new Map<string, string>()
  const menuOrders = new Map<string, string>()

  const add = (code: RegistryIssue['code'], moduleId: string, detail: string, routeId?: string) => {
    issues.push(routeId === undefined ? { code, moduleId, detail } : { code, moduleId, routeId, detail })
  }

  for (const mod of modules) {
    if (moduleIds.has(mod.id)) add('DUPLICATE_MODULE_ID', mod.id, `module id "${mod.id}" is registered twice`)
    moduleIds.add(mod.id)

    for (const route of mod.routes) {
      checkRoute(mod, route)
    }
  }

  function checkRoute(mod: ModuleRegistration, route: RouteRegistration) {
    const idMatch = route.id.startsWith(`${mod.id}.`) && ROUTE_NAME.test(route.id.slice(mod.id.length + 1))
    if (!idMatch) add('INVALID_ROUTE_ID', mod.id, `route id "${route.id}" must be "${mod.id}.<name>"`, route.id)
    const prevId = routeIds.get(route.id)
    if (prevId !== undefined) add('DUPLICATE_ROUTE_ID', mod.id, `route id "${route.id}" already used by ${prevId}`, route.id)
    else routeIds.set(route.id, mod.id)

    const pIssue = pathIssue(route.path)
    if (pIssue) add('INVALID_PATH', mod.id, `${route.path}: ${pIssue}`, route.id)
    const prevPath = paths.get(route.path)
    if (prevPath !== undefined) add('DUPLICATE_PATH', mod.id, `path "${route.path}" already used by ${prevPath}`, route.id)
    else paths.set(route.path, route.id)

    if (route.menu) {
      if (route.layout !== 'workspace') add('MENU_NOT_ALLOWED', mod.id, 'menu only on layout "workspace"', route.id)
      else if (hasParam(route.path)) add('MENU_NOT_ALLOWED', mod.id, 'menu not allowed on a path with parameters', route.id)
      if (route.enabled) {
        const key = `${route.menu.group}:${route.menu.order}`
        const other = menuOrders.get(key)
        if (other !== undefined) {
          add('DUPLICATE_MENU_ORDER', mod.id, `menu order ${route.menu.order} in "${route.menu.group}" already used by ${other}`, route.id)
        } else menuOrders.set(key, route.id)
      }
    }
    if (route.rightPanel && route.layout !== 'workspace') {
      add('PANEL_NOT_ALLOWED', mod.id, 'rightPanel only on layout "workspace"', route.id)
    }
  }

  return issues
}

export class RegistryError extends Error {
  readonly issues: readonly RegistryIssue[]
  constructor(issues: readonly RegistryIssue[]) {
    super(`Module registry is invalid: ${issues.map((i) => `${i.code} (${i.routeId ?? i.moduleId}: ${i.detail})`).join('; ')}`)
    this.name = 'RegistryError'
    this.issues = issues
  }
}
