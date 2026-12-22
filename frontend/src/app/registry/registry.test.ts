import { describe, expect, it } from 'vitest'
import contract from '../../../../docs/contracts/module-registry.ts?raw'
import types from './types.ts?raw'
import { modules } from './modules'
import { buildMenu, createRegistry, registerModule } from './registry'
import type { ModuleRegistration, RouteRegistration } from './types'
import { RegistryError, validateRegistry } from './validate'

const load = () => Promise.resolve({ default: () => null })

function route(id: string, path: string, extra: Partial<RouteRegistration> = {}): RouteRegistration {
  return { id, path, load, layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true, ...extra }
}
function mod(id: ModuleRegistration['id'], routes: RouteRegistration[]): ModuleRegistration {
  return { id, routes }
}
const codes = (list: readonly ModuleRegistration[]) => validateRegistry(list).map((i) => i.code)

describe('module registry validation', () => {
  it('A01-R11 accepts a valid registration', () => {
    expect(codes([mod('a03', [route('a03.posts', '/posts', { menu: { group: 'main', label: '전체 게시글', order: 10, icon: 'posts' } })])])).toEqual([])
  })

  it('A01-R11 rejects duplicate module ids', () => {
    expect(codes([mod('a03', []), mod('a03', [])])).toContain('DUPLICATE_MODULE_ID')
  })

  it('A01-R11 rejects duplicate route ids and duplicate paths across modules', () => {
    const result = codes([
      mod('a03', [route('a03.posts', '/posts')]),
      mod('a05', [route('a03.posts', '/posts')]),
    ])
    expect(result).toContain('DUPLICATE_ROUTE_ID')
    expect(result).toContain('DUPLICATE_PATH')
  })

  it('A01-R11 rejects route ids that do not start with the module id or are malformed', () => {
    expect(codes([mod('a03', [route('a05.posts', '/posts')])])).toContain('INVALID_ROUTE_ID')
    expect(codes([mod('a03', [route('a03.Posts_x', '/posts')])])).toContain('INVALID_ROUTE_ID')
    expect(codes([mod('a03', [route('a03', '/posts')])])).toContain('INVALID_ROUTE_ID')
  })

  it('A01-R11 rejects invalid paths', () => {
    for (const path of ['posts', '/posts/', '/posts?x=1', '//x', '/a b', '/posts/#x']) {
      expect(codes([mod('a03', [route('a03.x', path)])]), path).toContain('INVALID_PATH')
    }
    expect(codes([mod('a03', [route('a03.x', '/posts/:postId/edit')])])).toEqual([])
    expect(codes([mod('a01', [route('a01.nf', '*')])])).toEqual([])
  })

  it('A01-R11 rejects a menu on bare layout or on a path with parameters', () => {
    const menu = { group: 'admin', label: 'x', order: 1, icon: 'jobs' } as const
    expect(codes([mod('a09', [route('a09.x', '/x', { layout: 'bare', menu })])])).toContain('MENU_NOT_ALLOWED')
    expect(codes([mod('a09', [route('a09.job', '/jobs/:jobId', { menu })])])).toContain('MENU_NOT_ALLOWED')
  })

  it('A01-R11 rejects duplicate menu order inside a group but allows it across groups and for disabled routes', () => {
    const m = (group: 'create' | 'admin', order: number) => ({ group, label: 'x', order, icon: 'home' as const })
    expect(
      codes([mod('a03', [route('a03.a', '/a', { menu: m('admin', 10) }), route('a03.b', '/b', { menu: m('admin', 10) })])]),
    ).toContain('DUPLICATE_MENU_ORDER')
    expect(
      codes([mod('a03', [route('a03.a', '/a', { menu: m('admin', 10) }), route('a03.b', '/b', { menu: m('create', 10) })])]),
    ).toEqual([])
    expect(
      codes([mod('a03', [route('a03.a', '/a', { menu: m('admin', 10) }), route('a03.b', '/b', { menu: m('admin', 10), enabled: false })])]),
    ).toEqual([])
  })

  it('A01-R11 rejects a right panel on bare layout', () => {
    const rightPanel = { title: '패널', load: () => Promise.resolve({ default: () => null }), defaultOpen: false }
    expect(codes([mod('a02', [route('a02.x', '/x', { layout: 'bare', rightPanel })])])).toContain('PANEL_NOT_ALLOWED')
  })

  it('A01-R11 registerModule throws RegistryError and createRegistry refuses an invalid list', () => {
    expect(() => registerModule(mod('a03', [route('a03.a', '/a'), route('a03.b', '/a')]))).toThrow(RegistryError)
    expect(() => createRegistry([mod('a03', [route('a03.a', '/a')]), mod('a05', [route('a05.a', '/a')])])).toThrow(/DUPLICATE_PATH/)
  })

  it('A01-R11 the real registration list is valid and has the S1 routes', () => {
    expect(validateRegistry(modules)).toEqual([])
    const registry = createRegistry(modules)
    const ids = registry.routes.map((r) => r.id)
    expect(ids).toEqual(expect.arrayContaining(['a01.home', 'a01.not-found', 'a01.health', 'a10.login', 'a10.account', 'a10.connections']))
    expect(registry.routeById.get('a10.login')).toMatchObject({ layout: 'bare', access: 'anonymous', path: '/login' })
  })

  it('A01-R02 menu follows the fixed group order and ascending item order; disabled and role-denied routes are hidden', () => {
    const menu = (group: 'create' | 'main' | 'personal' | 'admin', order: number, label: string) => ({ group, label, order, icon: 'home' as const })
    const registry = createRegistry([
      mod('a03', [
        route('a03.z', '/z', { menu: menu('admin', 20, '시스템 둘') }),
        route('a03.a', '/a', { menu: menu('admin', 10, '시스템 하나') }),
        route('a03.l', '/l', { menu: menu('main', 10, '학습') }),
        route('a03.q', '/q', { menu: menu('create', 10, '빠른') }),
        route('a03.off', '/off', { menu: menu('create', 20, '꺼짐'), enabled: false }),
        route('a03.admin', '/admin', { menu: menu('main', 20, '관리자 전용'), roles: ['ADMIN'] }),
        route('a03.p', '/p', { menu: menu('personal', 10, '내 설정') }),
      ]),
    ])
    const labels = (role: 'ADMIN' | 'USER') => buildMenu(registry, role).flatMap((s) => [s.group, ...s.items.map((i) => i.menu.label)])
    expect(labels('ADMIN')).toEqual(['create', '빠른', 'main', '학습', '관리자 전용', 'personal', '내 설정', 'admin', '시스템 하나', '시스템 둘'])
    expect(labels('USER')).toEqual(['create', '빠른', 'main', '학습', 'personal', '내 설정', 'admin', '시스템 하나', '시스템 둘'])
  })

  it('A01-R11 types.ts is textually identical to docs/contracts/module-registry.ts', () => {
    const normalize = (s: string) => s.replace(/\r\n/g, '\n')
    expect(normalize(types)).toBe(normalize(contract))
  })
})
