import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { Status } from '../../shared/ui/Status'
import { getHistory } from './api'
import { a07Keys, useHasRoute } from './hooks'
import { a07Error, OPERATION_LABEL, OUTCOME_KIND, OUTCOME_LABEL, safeHttpsUrl, savedAs, shortSha } from './util'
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
        GitHub에 발행하거나 철회한 기록입니다. 글을 삭제해도 기록은 남습니다.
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
        <div className="a07-table">
          <div className="a07-event a07-event-head" aria-hidden="true">
            <span>결과</span>
            <span>글과 파일</span>
            <span>시각</span>
            <span>저장 시점 · 변경 기록</span>
            <span />
          </div>
          <ul className="a07-events" aria-label="발행 이력">
            {items.map((e) => {
              const file = safeHttpsUrl(e.file_url)
              const pr = safeHttpsUrl(e.pr_url)
              return (
                <li key={e.id} className="a07-event">
                  <Status kind={OUTCOME_KIND[e.outcome]}>{OUTCOME_LABEL[e.outcome]}</Status>
                  <div className="a07-event-main">
                    <h2 className="a07-pick-title">
                      {OPERATION_LABEL[e.operation]} · {e.title.trim() === '' ? '제목 없음' : e.title}
                    </h2>
                    <p className="hint a07-wrap">
                      {e.destination_label} · {file ? <a href={file} target="_blank" rel="noreferrer noopener">{e.path}</a> : e.path}
                    </p>
                    {e.outcome === 'FAILED' && <p className="hint">기존에 올라간 내용에는 영향이 없습니다.</p>}
                    {e.pr_number !== null && (
                      <p className="hint">Pull Request {pr ? <a href={pr} target="_blank" rel="noreferrer noopener">#{e.pr_number} 열기 (새 창)</a> : `#${e.pr_number}`}</p>
                    )}
                  </div>
                  <time className="a07-event-when" dateTime={e.created_at}>
                    {formatDateTime(e.created_at)}
                  </time>
                  <span className="a07-event-rev">
                    {savedAs(e.revision)} · <span className="sr-only">변경 기록 </span>
                    {shortSha(e.commit_sha)}
                  </span>
                  <span className="a07-event-links">
                    <Link className="btn btn-link" to={`/publish/github?post_id=${e.post_id}`} aria-label={`이 글의 발행 화면, ${e.title.trim() === '' ? '제목 없음' : e.title}`}>
                      발행 화면
                    </Link>
                    {e.job_id && hasJob && (
                      <Link className="btn btn-link" to={`/jobs/${e.job_id}`}>
                        작업 보기
                      </Link>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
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
