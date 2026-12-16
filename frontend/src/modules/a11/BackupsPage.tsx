import { Link } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { LoadingState } from '../../shared/ui/StateViews'
import { getBackups } from './api'
import { AdminError } from './Common'
import { BACKUP_STEP_LABEL, formatBytes } from './util'
import './a11.css'
import { MonitorTitle, Ring, Distribution } from './Monitor'
import { Icon } from '../../app/shell/icons'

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
  const succeeded = items.filter(b=>b.state==='SUCCESS').length
  const rate = items.length ? 100*succeeded/items.length : null
  return (
    <div className="page a11-page monitor">
      <MonitorTitle title="백업 기록" note="PC에서 예약하거나 직접 실행한 백업의 결과를 확인합니다." refresh={()=>void q.refetch()} busy={q.isFetching}>
        <Link className="btn btn-quiet" to="/admin/health"><Icon name="health"/>시스템 상태로 이동</Link>
      </MonitorTitle>
      {q.isPending && <LoadingState />}
      {q.isError && <AdminError error={q.error} onRetry={() => void q.refetch()} />}
      {summary && (
        <section className="card a11-section mon-overview" aria-labelledby="b-summary">
          <div className="mon-row">
            <h2 id="b-summary"><Icon name="history"/>최근 백업</h2>
            <div className="actions">
              {summary.state === 'UNKNOWN' ? (
              <span className="badge badge-muted">기록 없음</span>
            ) : summary.state === 'FAILED' ? (
              <span className="badge badge-error">최근 백업 실패</span>
            ) : (
              <span className="badge badge-ok">최근 백업 성공</span>
            )}
            {summary.stale === true && <span className="badge badge-warn">오래됨</span>}
            </div>
          </div>
          {summary.stale === true && (
            <p className="text a11-wrap">마지막 성공 백업이 {summary.stale_after_hours}시간보다 오래되었습니다. 백업을 실행해 주세요.</p>
          )}
          <dl className="rows mon-backup-dates">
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
          {items.length > 0 && <div className="mon-rate">
            <Ring value={rate} label={rate?.toFixed(1)+'%'} color="var(--teal)"/>
            <div><strong>불러온 백업 {items.length}건의 성공률</strong>
              <Distribution segments={[{count:succeeded,color:'var(--teal)'},{count:items.length-succeeded,color:'var(--red)'}]}/>
              <div className="mon-legend">
                <span><i style={{background:'var(--teal)'}}/>성공 {succeeded}건</span>
                <span><i style={{background:'var(--red)'}}/>실패 {items.length-succeeded}건</span>
              </div>
            </div>
          </div>}
        </section>
      )}
      {q.data && items.length === 0 && (
        <section className="card mon-empty">
          <svg width="120" height="98" viewBox="0 0 120 98" fill="none" stroke="var(--primary)" strokeWidth="2.4" aria-hidden="true">
            <circle cx="60" cy="49" r="46" stroke="none" fill="var(--nav-active-bg)"/>
            <path d="M32 27v40a25 9 0 0 0 50 0V27" fill="var(--surface)"/>
            <ellipse cx="57" cy="27" rx="25" ry="9" fill="var(--surface)"/>
            <path d="M32 40a25 9 0 0 0 50 0M32 53a25 9 0 0 0 50 0"/>
            <circle cx="82" cy="64" r="17" fill="var(--surface)"/>
            <path d="M82 55v10l6 3" strokeLinecap="round"/>
          </svg>
          <h2>백업을 한 번도 기록하지 않았습니다.</h2>
          <p className="hint">운영 문서의 백업 절에 따라 PC에서 백업 스크립트를 실행하세요.<br/>완료하면 이곳에서 성공 여부와 파일 크기, 복원 시험 결과를 확인할 수 있습니다.</p>
        </section>
      )}
      <p className="mon-pc hint"><Icon name="recent"/>PC가 꺼져 있던 동안에는 예약 백업이 실행되지 않습니다.</p>
      {items.length > 0 && (
        <ul className="mon-history" aria-label="백업 목록">
          {items.map((b) => (
            <li key={b.id} className={'card a11-item '+(b.state==='SUCCESS'?'mon-success':'mon-failed')}>
              <div className="mon-row">
              <h2 className="a11-item-title">{formatDateTime(b.started_at)}</h2>
              <div className="a11-meta">
                <span className={`badge ${b.state === 'SUCCESS' ? 'badge-ok' : 'badge-error'}`}>{b.state === 'SUCCESS' ? '성공' : '실패'}</span>
                <span className="badge badge-muted">{ENV_LABEL[b.environment]}</span>
                <span className={`badge ${RESTORE_BADGE[b.restore_test.state]}`}>{RESTORE_LABEL[b.restore_test.state]}</span>
              </div>
              </div>
              {b.state === 'FAILED' && (
                <p className="text a11-wrap">실패한 단계: {b.error_code ? (BACKUP_STEP_LABEL[b.error_code] ?? b.error_code) : '알 수 없음'}</p>
              )}
              <div className="mon-sizes">
                <div className="mon-legend">
                  <span><i style={{background:'var(--blue)'}}/>DB 덤프 {formatBytes(b.db_dump_bytes)}</span>
                  <span><i style={{background:'var(--violet)'}}/>데이터 보관본 {formatBytes(b.data_archive_bytes)}</span>
                </div>
                {b.db_dump_bytes!==null && b.data_archive_bytes!==null &&
                  <Distribution segments={[{count:b.db_dump_bytes,color:'var(--blue)'},{count:b.data_archive_bytes,color:'var(--violet)'}]}/>}
              </div>
              <dl className="rows">
                <div className="row">
                  <dt>끝난 시각</dt>
                  <dd>{b.finished_at ? formatDateTime(b.finished_at) : '끝나지 않음'}</dd>
                </div>
                <div className="row">
                  <dt>보관 파일 수</dt>
                  <dd>{b.data_file_count===null?'측정 불가':b.data_file_count+'개'}</dd>
                </div>
                <div className="row">
                  <dt>복원 시험</dt>
                  <dd>{b.restore_test.tested_at ? formatDateTime(b.restore_test.tested_at) : '복원 시험 안 함'}
                    {b.restore_test.target_environment && ' · '+ENV_LABEL[b.restore_test.target_environment]}</dd>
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
