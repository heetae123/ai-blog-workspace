import { registerModule } from '../../app/registry/registry'

// A05 routes (MODULE_CONTRACTS.md 11.1). The post-level pages are reached from the A03 post detail page and have no menu.
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a05 = registerModule({
  id: 'a05',
  routes: [
    { id: 'a05.drive', path: '/storage/drive', load: () => import('./DrivePage'), ...access },
    { id: 'a05.sync', path: '/storage/sync', load: () => import('./SyncPage'), ...access },
    { id: 'a05.versions', path: '/posts/:postId/versions', load: () => import('./PostVersionsPage'), ...access },
    { id: 'a05.post-drive', path: '/posts/:postId/drive', load: () => import('./PostDrivePage'), ...access },
  ],
})
