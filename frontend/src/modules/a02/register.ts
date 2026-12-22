import { registerModule } from '../../app/registry/registry'

// A02 routes (MODULE_CONTRACTS.md 11.1, 16.1). /posts/new has the menu entry "새 글"; the editor route has the right panel
// (outline, references, save info, publish info), closed at first and opened from the editor's ⋯ menu and a leave guard (registered by the page through WorkspaceContext).
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a02 = registerModule({
  id: 'a02',
  routes: [
    { id: 'a02.new', path: '/posts/new', load: () => import('./EditorPage'), ownBar: true, menu: { group: 'create', label: '새 글', order: 10, icon: 'new-post' }, ...access },
    {
      id: 'a02.editor',
      path: '/posts/:postId/edit',
      load: () => import('./EditorPage'),
      ownBar: true,
      rightPanel: { title: '글 정보', load: () => import('./SidePanel'), defaultOpen: false, openFromPage: true },
      ...access,
    },
  ],
})
