import { registerModule } from '../../app/registry/registry'

// A08 route (MODULE_CONTRACTS.md 11.1, 18.4). The right panel shows the selected post's relations; the page pushes the node as payload.
export const a08 = registerModule({
  id: 'a08',
  routes: [
    {
      id: 'a08.graph',
      path: '/graph',
      load: () => import('./GraphPage'),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      menu: { group: 'learning', label: '지식 그래프', order: 50, icon: 'graph' },
      rightPanel: { title: '노드 상세', load: () => import('./RelationPanel'), defaultOpen: true },
      enabled: true,
    },
  ],
})
