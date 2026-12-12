import { registerModule } from '../../app/registry/registry'

// A11 routes (MODULE_CONTRACTS.md 20.7). /admin/* is ADMIN only; /notifications is for every logged-in role.
const admin = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN'], enabled: true } as const

export const a11 = registerModule({
  id: 'a11',
  routes: [
    { id: 'a11.notifications', path: '/notifications', load: () => import('./NotificationsPage'), layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], menu: { group: 'system', label: '알림', order: 25, icon: 'bell', badge: 'notifications.unread' }, enabled: true },
    { id: 'a11.logs', path: '/admin/logs', load: () => import('./LogsPage'), menu: { group: 'system', label: '시스템 로그', order: 30, icon: 'logs' }, ...admin },
    { id: 'a11.health', path: '/admin/health', load: () => import('./HealthPage'), menu: { group: 'system', label: '시스템 상태', order: 32, icon: 'health' }, ...admin },
    { id: 'a11.users', path: '/admin/users', load: () => import('./UsersPage'), menu: { group: 'system', label: '사용자 관리', order: 34, icon: 'users' }, ...admin },
    { id: 'a11.backups', path: '/admin/backups', load: () => import('./BackupsPage'), menu: { group: 'system', label: '백업 기록', order: 36, icon: 'backup' }, ...admin },
  ],
})
