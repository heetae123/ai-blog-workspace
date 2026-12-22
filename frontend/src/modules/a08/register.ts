import { registerModule } from '../../app/registry/registry'

// A08 route (MODULE_CONTRACTS.md 11.1, 18.4). The selected post is shown beside the map by the page itself, only while one is selected.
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
      menu: { group: 'main', label: '지식 그래프', order: 30, icon: 'graph' },
      enabled: true,
    },
  ],
})
