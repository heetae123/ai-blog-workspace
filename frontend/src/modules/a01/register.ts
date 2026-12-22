import { registerModule } from '../../app/registry/registry'

// A01 routes (MODULE_CONTRACTS.md 11.1). /recent lists the caller's last edited posts (GET /posts, 11.1).
// /settings (a01.settings) sends the user to the account page, where the display preferences live; it has no menu
// entry of its own (the "계정 설정" entry already opens it). The 404 page needs a login: route access has no "everyone" value.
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
      menu: { group: 'main', label: '홈', order: 10, icon: 'home' },
      enabled: true,
    },
    {
      id: 'a01.recent',
      path: '/recent',
      load: () => import('./RecentPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
    {
      id: 'a01.health',
      path: '/system/health',
      load: () => import('./HealthPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
    {
      id: 'a01.settings',
      path: '/settings',
      load: () => import('./SettingsRedirect'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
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
