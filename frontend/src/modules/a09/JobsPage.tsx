import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../app/shell/contexts'
import { formatDateTime } from '../../shared/format'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { listJobs, type Job, type JobFilters, type JobKind, type JobState } from './api'
import { a09Keys, usePostLink } from './hooks'
import { isActive, KIND_LABEL, KIND_ORDER, pollInterval, shortId, STATE_BADGE, STATE_LABEL, STATE_ORDER, stepLabel } from './util'
import './a09.css'

function parseFilters(sp: URLSearchParams, isAdmin: boolean): JobFilters {
  const state = sp.get('state')
  const kind = sp.get('kind')
  return {
    state: state && (STATE_ORDER as readonly string[]).includes(state) ? (state as JobState) : undefined,
    kind: kind && (KIND_ORDER as readonly string[]).includes(kind) ? (kind as JobKind) : undefined,
    post_id: sp.get('post_id') || undefined,
    scope: isAdmin && sp.get('scope') === 'all' ? 'all' : 'mine',
  }
}

export function TargetCell({ job }: { job: Job }) {
  const postLink = usePostLink()
  if (job.post_id) {
    // A finished permanent delete points at a post that no longer exists: show the id only.
    if (job.kind === 'POST_DELETE' && job.state === 'SUCCESS') return <span className="a09-target">삭제된 글 ({shortId(job.post_id)})</span>
    return (
      <Link className="a09-target" to={postLink(job.post_id)}>
        글 {shortId(job.post_id)}
      </Link>
    )
  }
  if (job.asset_id) return <span className="a09-target">자료 {shortId(job.asset_id)}</span>
  return <span className="a09-target">{shortId(job.id)}</span>
}

export default function JobsPage() {
  const { account } = useAuth()
  const isAdmin = account.role === 'ADMIN'
  const [sp, setSp] = useSearchParams()
  const queryClient = useQueryClient()
  const filters = parseFilters(sp, isAdmin)

  const list = useInfiniteQuery({
    queryKey: [...a09Keys.list, filters],
    queryFn: ({ pageParam, signal }) => listJobs(filters, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
    refetchInterval: (q) => {
      if (q.state.status === 'error') return false
      const items = q.state.data?.pages.flatMap((p) => p.items) ?? []
      return items.some(isActive) ? pollInterval() : false
    },
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const filtering = Boolean(filters.state || filters.kind || filters.post_id)

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(sp)
    if (value) next.set(key, value)
    else next.delete(key)
    setSp(next, { replace: true })
  }
  const reset = () => {
    const next = new URLSearchParams()
    if (isAdmin && filters.scope === 'all') next.set('scope', 'all')
    setSp(next, { replace: true })
  }

  return (
    <div className="page">
      <h1 className="page-title">작업 현황</h1>
      <p className="text page-lead">
        Drive 저장, GitHub 발행, 글 삭제 같은 백그라운드 작업의 진행 상태입니다. 실패했거나 확인이 필요한 작업은 눌러서 바로 조치할 수 있습니다.
      </p>

      <div className="a09-filters">
        <div className="field">
          <label htmlFor="a09-f-state">상태</label>
          <select id="a09-f-state" value={filters.state ?? ''} onChange={(e) => setParam('state', e.target.value)}>
            <option value="">전체</option>
            {STATE_ORDER.map((s) => (
              <option key={s} value={s}>
                {STATE_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="a09-f-kind">종류</label>
          <select id="a09-f-kind" value={filters.kind ?? ''} onChange={(e) => setParam('kind', e.target.value)}>
            <option value="">모든 종류</option>
            {KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        {isAdmin && (
          <div className="field field-check">
            <input id="a09-f-scope" type="checkbox" checked={filters.scope === 'all'} onChange={(e) => setParam('scope', e.target.checked ? 'all' : '')} />
            <label htmlFor="a09-f-scope">전체 사용자의 작업 보기</label>
          </div>
        )}
      </div>
      {filters.post_id && (
        <p className="text hint">
          글 {shortId(filters.post_id)}의 작업만 보고 있습니다.{' '}
          <button type="button" className="btn btn-quiet" onClick={() => setParam('post_id', '')}>
            글 필터 끄기
          </button>
        </p>
      )}

      {list.isPending && <LoadingState label="작업 목록을 불러오는 중…" />}
      {list.isError && (
        <ErrorState
          error={list.error}
          onRetry={() => void list.refetch()}
          action={
            <Link className="btn btn-quiet" to="/">
              홈으로 이동
            </Link>
          }
        />
      )}
      {list.data && items.length === 0 && (
        <EmptyState
          title={filtering ? '조건에 맞는 작업이 없습니다.' : '진행한 작업이 없습니다.'}
          action={
            filtering ? (
              <button type="button" className="btn" onClick={reset}>
                필터 초기화
              </button>
            ) : (
              <Link className="btn" to="/posts">
                게시글 목록으로
              </Link>
            )
          }
        >
          {filtering ? '상태나 종류를 바꿔 보세요.' : '글을 저장하거나 발행하면 여기에 작업이 나타납니다.'}
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a09-list" aria-label="작업 목록">
          {items.map((job) => (
            <li key={job.id} className="card a09-item">
              <div className="a09-item-head">
                <h2 className="a09-item-title">
                  <Link to={`/jobs/${job.id}`}>{KIND_LABEL[job.kind]}</Link>
                </h2>
                <span className={`badge ${STATE_BADGE[job.state]}`}>{STATE_LABEL[job.state]}</span>
                {job.cancel_requested && <span className="badge badge-warn">취소 요청됨</span>}
              </div>
              <dl className="a09-meta">
                <div>
                  <dt>대상</dt>
                  <dd>
                    <TargetCell job={job} />
                  </dd>
                </div>
                <div>
                  <dt>진행 단계</dt>
                  <dd>{job.step ? stepLabel(job.step) : '없음'}</dd>
                </div>
                <div>
                  <dt>시도</dt>
                  <dd>
                    {job.attempt}/{job.max_attempts}
                  </dd>
                </div>
                <div>
                  <dt>접수</dt>
                  <dd>{formatDateTime(job.created_at)}</dd>
                </div>
                <div>
                  <dt>갱신</dt>
                  <dd>{formatDateTime(job.updated_at)}</dd>
                </div>
                {filters.scope === 'all' && (
                  <div>
                    <dt>사용자</dt>
                    <dd>{shortId(job.owner_id)}</dd>
                  </div>
                )}
              </dl>
              <div className="actions">
                <Link className={job.allowed_actions.length > 0 ? 'btn' : 'btn btn-quiet'} to={`/jobs/${job.id}`} aria-label={`${KIND_LABEL[job.kind]} 작업 ${job.allowed_actions.length > 0 ? '처리하기' : '자세히 보기'}`}>
                  {job.state === 'REVIEW_REQUIRED' ? '확인하기' : job.state === 'FAILED' ? '원인 보기' : '자세히 보기'}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="actions a09-more">
          <button type="button" className="btn btn-quiet" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
      {list.isFetchNextPageError && <ErrorState error={list.error} onRetry={() => void list.fetchNextPage()} />}
      {items.length > 0 && (
        <p className="hint">
          <button type="button" className="btn btn-quiet" onClick={() => void queryClient.invalidateQueries({ queryKey: a09Keys.list })}>
            새로고침
          </button>
        </p>
      )}
    </div>
  )
}
