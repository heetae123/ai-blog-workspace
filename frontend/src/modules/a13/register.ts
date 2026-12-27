import { registerModule } from '../../app/registry/registry'

// A13 routes (MODULE_CONTRACTS.md 11.1, 22): questions about one's own posts. No menu entry (user decision B-10): the ways
// there are the box on the home page, the sidebar search and the post list (shared/ask.ts, shared/ui/AskBox.tsx).
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a13 = registerModule({
  id: 'a13',
  routes: [
    { id: 'a13.ask', path: '/ask', load: () => import('./AskPage'), ...access },
    { id: 'a13.scene', path: '/ask/how/:scene', load: () => import('./ScenePage'), ownBar: true, ...access },
  ],
})
