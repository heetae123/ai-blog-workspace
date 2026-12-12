import { registerModule } from '../../app/registry/registry'

// A09 routes (MODULE_CONTRACTS.md 11.1, 19.8). The failed-jobs badge is drawn by A01 from the `jobs.failed` source.
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a09 = registerModule({
  id: 'a09',
  routes: [
    { id: 'a09.jobs', path: '/jobs', load: () => import('./JobsPage'), menu: { group: 'system', label: '작업 현황', order: 20, icon: 'jobs', badge: 'jobs.failed' }, ...access },
    { id: 'a09.job', path: '/jobs/:jobId', load: () => import('./JobDetailPage'), ...access },
    { id: 'a09.post-delete', path: '/posts/:postId/delete', load: () => import('./PostDeletePage'), ...access },
  ],
})
