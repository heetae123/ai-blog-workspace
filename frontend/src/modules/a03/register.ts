import { registerModule } from '../../app/registry/registry'

// A03 routes (MODULE_CONTRACTS.md 11.1). /posts/new and /posts/:postId/edit belong to A02. Static paths (/posts/drafts, /posts/trash,
// /posts/import) rank before /posts/:postId in React Router. The dashboard is shown on A01's home (`/`) and also at /dashboard.
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a03 = registerModule({
  id: 'a03',
  routes: [
    // No menu entry: A01's home (`/`, menu "홈") renders this page through the registry; /dashboard stays a direct link.
    { id: 'a03.dashboard', path: '/dashboard', load: () => import('./DashboardPage'), ...access },
    { id: 'a03.posts', path: '/posts', load: () => import('./PostsPage'), menu: { group: 'learning', label: '게시글', order: 10, icon: 'posts' }, ...access },
    { id: 'a03.drafts', path: '/posts/drafts', load: () => import('./DraftsPage'), menu: { group: 'learning', label: '작성 중인 글', order: 20, icon: 'drafts' }, ...access },
    { id: 'a03.categories', path: '/categories', load: () => import('./CategoriesPage'), menu: { group: 'learning', label: '분류', order: 30, icon: 'category' }, ...access },
    { id: 'a03.tags', path: '/tags', load: () => import('./TagsPage'), menu: { group: 'learning', label: '태그', order: 40, icon: 'tag' }, ...access },
    { id: 'a03.trash', path: '/posts/trash', load: () => import('./TrashPage'), menu: { group: 'learning', label: '휴지통', order: 60, icon: 'trash' }, ...access },
    { id: 'a03.import', path: '/posts/import', load: () => import('./ImportPage'), ...access },
    { id: 'a03.post', path: '/posts/:postId', load: () => import('./PostDetailPage'), ...access },
  ],
})
