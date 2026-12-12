import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { getHistory } from './api'
import { a07Keys, useHasRoute } from './hooks'
import { a07Error, OPERATION_LABEL, OUTCOME_BADGE, OUTCOME_LABEL, safeHttpsUrl, shortSha } from './util'
import './a07.css'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default function HistoryPage() {
  const [params] = useSearchParams()
  const raw = params.get('post_id')
  const postId = raw && UUID_RE.test(raw) ? raw : undefined
  const hasJob = useHasRoute('a09.job')
  const q = useInfiniteQuery({
    queryKey: a07Keys.history(postId),
    queryFn: ({ pageParam, signal }) => getHistory({ cursor: pageParam, postId }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []

  return (
    <div className="page">
      <h1 className="page-title">발행 이력</h1>
      <p className="text page-lead">
        GitHub에 발행·철회한 기록입니다. 글을 삭제해도 기록은 남습니다.
        {postId && (
          <>
            {' '}
            이 글의 기록만 보는 중입니다. <Link to="/publish/history">전체 보기</Link>
          </>
        )}
      </p>
      {q.isPending && <LoadingState />}
      {q.isError && (
        <ErrorState
          message={a07Error(q.error)}
          onRetry={() => void q.refetch()}
          action={
            <Link className="btn btn-quiet" to="/publish/github">
              발행 설정으로 이동
            </Link>
          }
        />
      )}
      {q.data && items.length === 0 && (
        <EmptyState
          title="발행 기록이 없습니다."
          action={
            <Link className="btn" to="/publish/github">
              GitHub 발행 열기
            </Link>
          }
        >
          글을 발행하면 여기에 기록됩니다.
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a07-list a07-history" aria-label="발행 이력">
          {items.map((e) => {
            const file = safeHttpsUrl(e.file_url)
            const pr = safeHttpsUrl(e.pr_url)
            return (
              <li key={e.id} className="card a07-event">
                <p className="a07-event-head">
                  <span className={`badge ${OUTCOME_BADGE[e.outcome]}`}>{OUTCOME_LABEL[e.outcome]}</span>
                  <span className="a07-wrap">
                    <strong>{OPERATION_LABEL[e.operation]}</strong> · {e.title.trim() === '' ? '제목 없음' : e.title}
                  </span>
                </p>
                <dl className="rows a07-rows">
                  <div className="row">
                    <dt>시각</dt>
                    <dd>{formatDateTime(e.created_at)}</dd>
                  </div>
                  <div className="row">
                    <dt>저장소</dt>
                    <dd className="a07-wrap">{e.destination_label}</dd>
                  </div>
                  <div className="row">
                    <dt>파일</dt>
                    <dd className="a07-wrap">{file ? <a href={file} target="_blank" rel="noreferrer noopener">{e.path}</a> : e.path}</dd>
                  </div>
                  <div className="row">
                    <dt>저장 시점 · 변경 기록</dt>
                    <dd>
                      {e.revision === null ? '없음' : `${e.revision}번째 저장`} · {shortSha(e.commit_sha)}
                    </dd>
                  </div>
                  {e.pr_number !== null && (
                    <div className="row">
                      <dt>Pull Request</dt>
                      <dd>{pr ? <a href={pr} target="_blank" rel="noreferrer noopener">#{e.pr_number} 열기 (새 창)</a> : `#${e.pr_number}`}</dd>
                    </div>
                  )}
                </dl>
                {e.outcome === 'FAILED' && <p className="hint">실패한 발행은 기존에 올라간 내용에 영향을 주지 않았습니다.</p>}
                <p className="a07-event-links">
                  <Link to={`/publish/github?post_id=${e.post_id}`}>이 글의 발행 화면</Link>
                  {e.job_id && hasJob && <Link to={`/jobs/${e.job_id}`}>작업 보기</Link>}
                </p>
              </li>
            )
          })}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="actions a07-actions">
          <button type="button" className="btn btn-quiet" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
      {q.isFetchNextPageError && (
        <p className="field-error" role="alert">
          다음 기록을 불러오지 못했습니다. 다시 눌러 주세요.
        </p>
      )}
    </div>
  )
}
