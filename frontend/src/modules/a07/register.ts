import { registerModule } from '../../app/registry/registry'

// A07 routes (MODULE_CONTRACTS.md 11.1, 17). The editor/post pages link to /publish/github?post_id=<id>.
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a07 = registerModule({
  id: 'a07',
  routes: [
    { id: 'a07.github', path: '/publish/github', load: () => import('./GithubPage'), menu: { group: 'publish', label: 'GitHub 발행', order: 10, icon: 'github' }, ...access },
    { id: 'a07.history', path: '/publish/history', load: () => import('./HistoryPage'), menu: { group: 'publish', label: '발행 이력', order: 20, icon: 'history' }, ...access },
  ],
})
