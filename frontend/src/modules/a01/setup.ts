import { useConnections, useDashboard } from '../../shared/api/queries'

type StepKey = 'drive' | 'github' | 'post' | 'publish'

export interface SetupStep {
  key: StepKey
  label: string
  text: string
  to: string
  action: string
}

/** The way from a new account to the first published post (MODULE_CONTRACTS 11.4). */
export const SETUP_STEPS: readonly SetupStep[] = [
  { key: 'drive', label: 'Google Drive 연결', text: '쓴 글의 원본을 내 Drive에 보관합니다.', to: '/settings/connections', action: 'Drive 연결하기' },
  { key: 'github', label: 'GitHub 연결', text: '글을 올릴 내 GitHub 계정을 연결합니다.', to: '/settings/connections', action: 'GitHub 연결하기' },
  { key: 'post', label: '첫 글 저장', text: '제목과 본문을 쓰면 저절로 저장됩니다.', to: '/posts/new', action: '글 쓰기' },
  { key: 'publish', label: '첫 발행', text: '미리보기로 확인한 뒤 내 저장소에 올립니다.', to: '/publish/github', action: '발행하러 가기' },
]

/** Which steps are done. `done` is null while (or when) a source cannot be read: then no step is claimed. */
export function useSetup(): { done: Record<StepKey, boolean> | null; next: SetupStep | null; at: number } {
  const connections = useConnections()
  const dashboard = useDashboard()
  const c = connections.data?.items
  const d = dashboard.data
  if (!c || !d) return { done: null, next: null, at: 0 }
  const connected = (provider: 'GOOGLE_DRIVE' | 'GITHUB') => c.some((x) => x.provider === provider && x.connected)
  const done = {
    drive: connected('GOOGLE_DRIVE'),
    github: connected('GITHUB'),
    post: d.recent.some((p) => p.revision > 0) || d.published_current > 0,
    publish: d.published_current > 0 || d.recent.some((p) => p.published_revision !== null),
  }
  const next = SETUP_STEPS.find((s) => !done[s.key]) ?? null
  return { done, next, at: next ? SETUP_STEPS.indexOf(next) + 1 : 0 }
}
