import { registerModule } from '../../app/registry/registry'

// A13 routes (MODULE_CONTRACTS.md 11.1, 22): questions about one's own posts, and the lab where the way they are answered is
// made. Both have a menu entry (B-19). Other ways to a question are the box on the home page, the sidebar search and the post
// list (shared/ask.ts, shared/ui/AskBox.tsx).
const access = { layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true } as const

export const a13 = registerModule({
  id: 'a13',
  routes: [
    { id: 'a13.ask', path: '/ask', load: () => import('./AskPage'), menu: { group: 'main', label: '물어보기', order: 22, icon: 'ask' }, ...access },
    { id: 'a13.scene', path: '/ask/how/:scene', load: () => import('./MovedPage'), ...access },
    // The RAG lab (B02 phase 3): the RAGs that there are, making one in three questions, comparing, keeping, turning on.
    { id: 'a13.lab', path: '/lab', load: () => import('./lab/LabPage'), menu: { group: 'main', label: 'RAG 실험실', order: 24, icon: 'lab' }, ...access },
    { id: 'a13.make', path: '/lab/make', load: () => import('./lab/make/MakePage'), ...access },
    { id: 'a13.make-question', path: '/lab/make/:n', load: () => import('./lab/make/MakePage'), ...access },
    { id: 'a13.compare', path: '/lab/compare', load: () => import('./lab/make/ComparePage'), ...access },
    { id: 'a13.save', path: '/lab/save', load: () => import('./lab/make/SavePage'), ...access },
    { id: 'a13.on', path: '/lab/on', load: () => import('./lab/make/OnPage'), ...access },
    { id: 'a13.rag', path: '/lab/rags/:id', load: () => import('./lab/RagPage'), ...access },
    // "배우기" (B02 phase 1): the practice network learns in the browser.
    { id: 'a13.learn', path: '/lab/learn', load: () => import('./lab/LearnPage'), ...access },
    { id: 'a13.learn-step', path: '/lab/learn/:step', load: () => import('./lab/LearnPage'), ...access },
    { id: 'a13.learn-look', path: '/lab/learn/:step/:n', load: () => import('./lab/LearnPage'), ...access },
    // How a question becomes an answer, and the advanced settings (B02 phase 2): what other values would do.
    { id: 'a13.how', path: '/lab/how', load: () => import('./lab/HowPage'), ...access },
    { id: 'a13.how-look', path: '/lab/how/:n', load: () => import('./lab/HowPage'), ...access },
    { id: 'a13.tune', path: '/lab/tune', load: () => import('./lab/tune/TunePage'), ...access },
    { id: 'a13.tune-part', path: '/lab/tune/:part', load: () => import('./lab/tune/TunePage'), ...access },
    { id: 'a13.tune-view', path: '/lab/tune/:part/:view', load: () => import('./lab/tune/TunePage'), ...access },
    { id: 'a13.tune-look', path: '/lab/tune/:part/:view/:n', load: () => import('./lab/tune/TunePage'), ...access },
  ],
})
