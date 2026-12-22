import { registerModule } from '../../app/registry/registry'

// A06 routes (MODULE_CONTRACTS.md 11.1 / 15). `/posts/:postId/references` is opened from the post screens; it has no menu entry.
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a06 = registerModule({
  id: 'a06',
  routes: [
    { id: 'a06.references', path: '/references', load: () => import('./ReferencesPage'), menu: { group: 'main', label: '자료', order: 40, icon: 'reference' }, ...access },
    { id: 'a06.reference', path: '/references/:referenceId', load: () => import('./ReferenceDetailPage'), ...access },
    { id: 'a06.assets', path: '/assets', load: () => import('./AssetsPage'), ...access },
    { id: 'a06.asset', path: '/assets/:assetId', load: () => import('./AssetDetailPage'), ...access },
    { id: 'a06.post-references', path: '/posts/:postId/references', load: () => import('./PostReferencesPage'), ...access },
  ],
})
