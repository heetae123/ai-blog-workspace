import { registerModule } from '../../app/registry/registry'

export const a10 = registerModule({
  id: 'a10',
  routes: [
    {
      id: 'a10.login',
      path: '/login',
      load: () => import('./LoginPage'),
      layout: 'bare',
      access: 'anonymous',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
    {
      id: 'a10.account',
      path: '/settings/account',
      load: () => import('./AccountPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      menu: { group: 'personal', label: '설정', order: 30, icon: 'settings' },
      enabled: true,
    },
    {
      id: 'a10.connections',
      path: '/settings/connections',
      load: () => import('./ConnectionsPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      menu: { group: 'personal', label: '연결', order: 20, icon: 'drive' },
      enabled: true,
    },
  ],
})
