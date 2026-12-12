import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useRegistry } from '../../app/shell/contexts'
import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'
import { formatDateTime } from '../../shared/format'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import './a01.css'

type Post = components['schemas']['Post']
type PostPage = components['schemas']['PostPage']

const EDITING_LABEL: Record<Post['editing_state'], string> = { DRAFT: '작성 중', ACTIVE: '작성 완료' }

/** Recently edited posts (MODULE_CONTRACTS 11.1: `GET /posts?limit=20`, newest edit first). */
export default function RecentPage() {
  const hasEditor = useRegistry().routeById.has('a02.editor')
  const q = useQuery({
    queryKey: ['a01', 'recent'],
    queryFn: async ({ signal }) => (await apiFetch<PostPage>('/posts?limit=20&sort=UPDATED_DESC', { signal })).data.items,
  })
  return (
    <div className="page">
      <h1 className="page-title">최근 작업</h1>
      <p className="text page-lead">최근에 수정한 글 20개입니다.</p>
      {q.isPending && <LoadingState />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && q.data.length === 0 && <EmptyState title="아직 작업한 글이 없습니다.">글을 쓰기 시작하면 이곳에 최근 작업이 나타납니다.</EmptyState>}
      {q.data && q.data.length > 0 && (
        <ul className="a01-recent-list">
          {q.data.map((p) => (
            <li key={p.id} className="card a01-recent-item">
              <Link className="a01-recent-title" to={hasEditor ? `/posts/${p.id}/edit` : `/posts/${p.id}`}>
                {p.title.trim() === '' ? '제목 없음' : p.title}
              </Link>
              <span className="hint">
                {EDITING_LABEL[p.editing_state]} · 수정 {formatDateTime(p.updated_at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
