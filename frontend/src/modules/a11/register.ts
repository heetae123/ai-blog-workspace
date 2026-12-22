import { registerModule } from '../../app/registry/registry'

// A11 routes (MODULE_CONTRACTS.md 20.7). /admin/* is ADMIN only; /notifications is for every logged-in role.
const admin = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN'], enabled: true } as const

export const a11 = registerModule({
  id: 'a11',
  routes: [
    { id: 'a11.notifications', path: '/notifications', load: () => import('./NotificationsPage'), layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], menu: { group: 'personal', label: '알림·작업', order: 10, icon: 'bell', badge: 'notifications.unread' }, enabled: true },
    { id: 'a11.logs', path: '/admin/logs', load: () => import('./LogsPage'), menu: { group: 'admin', label: '시스템 로그', order: 20, icon: 'logs' }, ...admin },
    { id: 'a11.health', path: '/admin/health', load: () => import('./HealthPage'), menu: { group: 'admin', label: '시스템 상태', order: 10, icon: 'health' }, ...admin },
    { id: 'a11.users', path: '/admin/users', load: () => import('./UsersPage'), menu: { group: 'admin', label: '사용자 관리', order: 30, icon: 'users' }, ...admin },
    { id: 'a11.backups', path: '/admin/backups', load: () => import('./BackupsPage'), menu: { group: 'admin', label: '백업 기록', order: 40, icon: 'backup' }, ...admin },
  ],
})
