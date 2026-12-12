import { registerModule } from '../../app/registry/registry'

// A05 routes (MODULE_CONTRACTS.md 11.1). The post-level pages are reached from the A03 post detail page and have no menu.
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a05 = registerModule({
  id: 'a05',
  routes: [
    { id: 'a05.drive', path: '/storage/drive', load: () => import('./DrivePage'), menu: { group: 'storage', label: 'Google Drive', order: 10, icon: 'drive' }, ...access },
    { id: 'a05.sync', path: '/storage/sync', load: () => import('./SyncPage'), menu: { group: 'storage', label: '저장 현황', order: 20, icon: 'sync' }, ...access },
    { id: 'a05.versions', path: '/posts/:postId/versions', load: () => import('./PostVersionsPage'), ...access },
    { id: 'a05.post-drive', path: '/posts/:postId/drive', load: () => import('./PostDrivePage'), ...access },
  ],
})
