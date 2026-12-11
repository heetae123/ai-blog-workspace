import { registerModule } from '../../app/registry/registry'

// A01 routes (MODULE_CONTRACTS.md 11.1). /recent, /settings are registered when their data exists (A03 in S2, see A10 account page for
// display preferences); no placeholder menus.
export const a01 = registerModule({
  id: 'a01',
  routes: [
    {
      id: 'a01.home',
      path: '/',
      load: () => import('./HomePage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      menu: { group: 'quick', label: '홈', order: 10, icon: 'home' },
      enabled: true,
    },
    {
      id: 'a01.health',
      path: '/system/health',
      load: () => import('./HealthPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      menu: { group: 'system', label: '서버 상태', order: 50, icon: 'health' },
      enabled: true,
    },
    {
      id: 'a01.not-found',
      path: '*',
      load: () => import('./NotFoundPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
  ],
})
