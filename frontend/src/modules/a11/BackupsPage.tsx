import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { EmptyState, LoadingState } from '../../shared/ui/StateViews'
import { getBackups } from './api'
import { AdminError } from './Common'
import { BACKUP_STEP_LABEL, formatBytes } from './util'
import './a11.css'

const ENV_LABEL = { TEST: '테스트', STAGING: '스테이징', PROD: '운영' } as const
const RESTORE_LABEL = { NOT_TESTED: '복원 시험 안 함', PASSED: '복원 시험 통과', FAILED: '복원 시험 실패' } as const
const RESTORE_BADGE = { NOT_TESTED: 'badge-muted', PASSED: 'badge-ok', FAILED: 'badge-error' } as const

export default function BackupsPage() {
  const q = useInfiniteQuery({
    queryKey: ['a11', 'backups'],
    queryFn: ({ pageParam, signal }) => getBackups(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  const summary = q.data?.pages[0]?.summary
  return (
    <div className="page a11-page">
      <h1 className="page-title">백업 기록</h1>
      <p className="text page-lead">백업은 PC에서 예약 작업이나 수동으로 실행하며, 이 화면은 결과만 보여 줍니다. PC가 꺼져 있던 동안은 백업이 실행되지 않습니다.</p>
      {q.isPending && <LoadingState />}
      {q.isError && !q.data && <AdminError error={q.error} onRetry={() => void q.refetch()} />}
      {summary && (
        <section className="card a11-section" aria-labelledby="b-summary">
          <div className="a11-head">
            <h2 id="b-summary" className="card-title">
              요약
            </h2>
            {summary.state === 'UNKNOWN' ? (
              <span className="badge badge-muted">기록 없음</span>
            ) : summary.state === 'FAILED' ? (
              <span className="badge badge-error">최근 백업 실패</span>
            ) : (
              <span className="badge badge-ok">최근 백업 성공</span>
            )}
            {summary.stale === true && <span className="badge badge-warn">오래됨</span>}
          </div>
          {summary.stale === true && (
            <p className="text a11-wrap">마지막 성공 백업이 {summary.stale_after_hours}시간보다 오래되었습니다. 백업을 실행해 주세요.</p>
          )}
          <dl className="rows">
            <div className="row">
              <dt>마지막 성공</dt>
              <dd>{formatDateTime(summary.last_success_at)}</dd>
            </div>
            <div className="row">
              <dt>마지막 시도</dt>
              <dd>{formatDateTime(summary.last_attempt_at)}</dd>
            </div>
            <div className="row">
              <dt>마지막 복원 시험</dt>
              <dd>{summary.last_restore_test_at ? formatDateTime(summary.last_restore_test_at) : '복원 시험 안 함'}</dd>
            </div>
          </dl>
          <Link className="btn btn-quiet a11-link" to="/admin/health">
            시스템 상태로 이동
          </Link>
        </section>
      )}
      {q.data && items.length === 0 && (
        <EmptyState title="백업을 한 번도 기록하지 않았습니다.">
          백업 스크립트를 실행하면 결과가 여기에 쌓입니다. 실행 방법은 운영 문서의 백업 절을 확인해 주세요.
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a11-list" aria-label="백업 목록">
          {items.map((b) => (
            <li key={b.id} className="card a11-item">
              <div className="a11-meta">
                <span className={`badge ${b.state === 'SUCCESS' ? 'badge-ok' : 'badge-error'}`}>{b.state === 'SUCCESS' ? '성공' : '실패'}</span>
                <span className="badge badge-muted">{ENV_LABEL[b.environment]}</span>
                <span className={`badge ${RESTORE_BADGE[b.restore_test.state]}`}>{RESTORE_LABEL[b.restore_test.state]}</span>
              </div>
              <h2 className="a11-item-title">{formatDateTime(b.started_at)}</h2>
              {b.state === 'FAILED' && (
                <p className="text a11-wrap">실패한 단계: {b.error_code ? (BACKUP_STEP_LABEL[b.error_code] ?? b.error_code) : '알 수 없음'}</p>
              )}
              <dl className="rows">
                <div className="row">
                  <dt>끝난 시각</dt>
                  <dd>{b.finished_at ? formatDateTime(b.finished_at) : '끝나지 않음'}</dd>
                </div>
                <div className="row">
                  <dt>DB 덤프 크기</dt>
                  <dd>{formatBytes(b.db_dump_bytes)}</dd>
                </div>
                <div className="row">
                  <dt>데이터 보관본</dt>
                  <dd>
                    {formatBytes(b.data_archive_bytes)}
                    {b.data_file_count !== null && ` (파일 ${b.data_file_count}개)`}
                  </dd>
                </div>
                <div className="row">
                  <dt>암호화</dt>
                  <dd>{b.encrypted ? '예' : '아니요'}</dd>
                </div>
                <div className="row">
                  <dt>보관 매체</dt>
                  <dd>{b.location_label || '지정 안 됨'}</dd>
                </div>
                <div className="row">
                  <dt>앱 버전</dt>
                  <dd>{b.app_version}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            더 보기
          </button>
        </div>
      )}
    </div>
  )
}
