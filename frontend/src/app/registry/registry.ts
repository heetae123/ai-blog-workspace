import type { MenuEntry, ModuleRegistration, Role, RouteRegistration } from './types'
import { MENU_GROUP_ORDER, RegistryError, validateRegistry } from './validate'

/** Called by each module's own register.ts. Validates the module alone (throws on any issue) and returns it. */
export function registerModule(registration: ModuleRegistration): ModuleRegistration {
  const issues = validateRegistry([registration])
  if (issues.length > 0) throw new RegistryError(issues)
  return registration
}

export interface MenuItem {
  route: RouteRegistration
  menu: MenuEntry
  path: string
}
export interface MenuSection {
  group: MenuEntry['group']
  items: MenuItem[]
}

export interface AppRegistry {
  modules: readonly ModuleRegistration[]
  /** Enabled routes in registration order. */
  routes: readonly RouteRegistration[]
  routeById: ReadonlyMap<string, RouteRegistration>
}

/** Validates the full list and returns the enabled routes. Throws RegistryError so the app never starts invalid. */
export function createRegistry(modules: readonly ModuleRegistration[]): AppRegistry {
  const issues = validateRegistry(modules)
  if (issues.length > 0) throw new RegistryError(issues)
  const routes = modules.flatMap((m) => m.routes).filter((r) => r.enabled)
  return { modules, routes, routeById: new Map(routes.map((r) => [r.id, r])) }
}

export function canAccess(route: RouteRegistration, role: Role): boolean {
  return route.access === 'anonymous' || route.roles.includes(role)
}

/** Menu sections in fixed group order, items ascending by `order`. Disabled routes and routes the role cannot open are not listed. */
export function buildMenu(registry: AppRegistry, role: Role): MenuSection[] {
  const sections: MenuSection[] = []
  for (const group of MENU_GROUP_ORDER) {
    const items = registry.routes
      .filter((r): r is RouteRegistration & { menu: MenuEntry } => r.menu?.group === group && r.layout === 'workspace' && canAccess(r, role))
      .map((r) => ({ route: r, menu: r.menu, path: r.path }))
      .sort((a, b) => a.menu.order - b.menu.order)
    if (items.length > 0) sections.push({ group, items })
  }
  return sections
}
